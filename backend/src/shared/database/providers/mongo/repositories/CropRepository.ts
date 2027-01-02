import {inject, injectable} from 'inversify';
import {Collection, ObjectId} from 'mongodb';
import {BadRequestError, InternalServerError} from 'routing-controllers';
import {GLOBAL_TYPES} from '#root/types.js';
import {MongoDatabase} from '#root/shared/index.js';
import {ICrop, ICropAlias, CropType, ALLOWED_CROP_TYPES, CropListSort, CropListFilters} from '#root/shared/interfaces/models.js';
import {ICropRepository} from '#root/shared/database/interfaces/ICropRepository.js';


/** Allowed shape of an extra_fields key, and how many one alias may carry. */
const EXTRA_ALIAS_KEY = /^[a-z][a-z0-9_]{0,49}$/;
const MAX_EXTRA_ALIAS_KEYS = 20;

@injectable()
export class CropRepository implements ICropRepository {
  private CropCollection: Collection<ICrop>;

  constructor(
    @inject(GLOBAL_TYPES.Database)
    private db: MongoDatabase,
  ) {}

  private async init(): Promise<void> {
    this.CropCollection = await this.db.getCollection<ICrop>('crop_master');
    await this.ensureIndexes();
  }

  private async ensureIndexes(): Promise<void> {
    try {
      await this.CropCollection.createIndex({name: 1}, {unique: true});
      // Drop old flat-string aliases index if it exists (schema migration)
      try { await this.CropCollection.dropIndex('aliases_1'); } catch { /* already gone */ }
      // Index english_representation for fast search queries
      await this.CropCollection.createIndex({'aliases.english_representation': 1}, {sparse: true});
      await this.CropCollection.createIndex({type: 1}, {sparse: true});
    } catch (error) {
      console.error('Failed to create crop indexes:', error);
    }
  }

  private static escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Title-case every word in a value for storage, regardless of separator, so a cell
   * holding multiple names ("vari,paddy") capitalises each one: "Vari,Paddy". Separators
   * (comma / slash / space / hyphen) and digits are preserved.
   *   "wheat crop"  → "Wheat Crop"
   *   "vari,paddy"  → "Vari,Paddy"
   */
  private static toTitleCase(value?: string): string {
    return (value ?? '')
      .trim()
      .toLowerCase()
      .replace(/[a-z]+/g, w => w.charAt(0).toUpperCase() + w.slice(1));
  }

  /**
   * Optional alias metadata kept as entered: the expert, the remark, and extra_fields.
   * extra_fields keys are restricted to a safe snake_case pattern and capped in number
   * so a sheet cannot inject operators or bloat a document.
   */
  private static aliasMeta(alias: ICropAlias): Partial<ICropAlias> {
    const extras = Object.entries(alias.extra_fields ?? {})
      .filter(([key, value]) => EXTRA_ALIAS_KEY.test(key) && typeof value === 'string' && value.trim())
      .slice(0, MAX_EXTRA_ALIAS_KEYS)
      .map(([key, value]) => [key, value.trim()]);
    return {
      ...(alias.agri_expert?.trim() && {agri_expert: alias.agri_expert.trim()}),
      ...(alias.remark?.trim() && {remark: alias.remark.trim()}),
      ...(extras.length && {extra_fields: Object.fromEntries(extras)}),
    };
  }

  /** Extract the searchable English string from either a legacy string alias or a new ICropAlias object */
  private static getEnRepr(alias: any): string {
    return typeof alias === 'string' ? alias : (alias?.english_representation ?? '');
  }

  // ─── CREATE ────────────────────────────────────────────────────────────────

  async createCrop(
    name: string,
    createdBy: string,
    aliases?: ICropAlias[],
    type?: CropType,
    status?: string,
    crops?: string[],
    scientificName?: string | null,
  ): Promise<ICrop> {
    try {
      if (!this.CropCollection) await this.init();

      const allNames = [
        name.trim(),
        ...(aliases || []).flatMap(a => [
          (a.english_representation ?? '').trim(),
          (a.native_representation ?? '').trim(),
        ]),
      ].filter(Boolean);

      const orConditions: any[] = [];
      for (const n of allNames) {
        const escaped = CropRepository.escapeRegex(n);
        orConditions.push({name: {$regex: `^${escaped}$`, $options: 'i'}});
        orConditions.push({aliases: {$regex: `^${escaped}$`, $options: 'i'}});
        orConditions.push({'aliases.english_representation': {$regex: `^${escaped}$`, $options: 'i'}});
        orConditions.push({'aliases.native_representation': {$regex: `^${escaped}$`, $options: 'i'}});
      }

      const existing = await this.CropCollection.findOne({$or: orConditions});

      if (existing) {
        const conflictingValue = allNames.find(n => {
          const regex = new RegExp(`^${CropRepository.escapeRegex(n)}$`, 'i');
          return regex.test(existing.name) ||
            existing.aliases?.some(a =>
              regex.test(CropRepository.getEnRepr(a)) ||
              (typeof a !== 'string' && regex.test(a.native_representation || ''))
            );
        });
        throw new BadRequestError(
          `Entry with name or alias "${conflictingValue}" already exists as "${existing.name}".`,
        );
      }

      const resolvedType = type ?? 'crop';
      // Title-case crops/other for consistency; chemicals keep their exact casing (e.g. "2,4-D").
      const norm = (v?: string) =>
        resolvedType === 'chemical'
          ? (v ?? '').trim()
          : CropRepository.toTitleCase(v);
      const now = new Date();
      const payload: ICrop = {
       name: norm(name),
        type: resolvedType,
        aliases: (aliases || []).map(a => ({
          language: norm(a.language),
          region: norm(a.region),
          english_representation: norm(a.english_representation),
          native_representation: (a.native_representation ?? '').trim(),
          source_link: a.source_link?.trim() || undefined,
          page_number: a.page_number?.trim() || undefined,
          ...CropRepository.aliasMeta(a),
        })),
        createdBy: new ObjectId(createdBy),
        createdAt: now,
        updatedAt: now,
      };

      // Scientific name is stored as entered (binomial nomenclature has its own
      // casing rules, e.g. "Oryza sativa") — trim only, never title-case.
      if (scientificName && scientificName.trim()) {
        payload.scientificName = scientificName.trim();
      }

      // Store status only for chemicals
      if (resolvedType === 'chemical') {
        if (status) payload.status = status;
        if (crops) payload.crops = crops;
      }

      const {insertedId} = await this.CropCollection.insertOne(payload);

      return {
        ...payload,
        _id: insertedId.toString(),
        createdBy: payload.createdBy?.toString(),
      } as ICrop;
    } catch (error: any) {
      if (error instanceof BadRequestError) throw error;
      throw new InternalServerError(`Failed to create entry: ${error.message}`);
    }
  }

  /** Distinct crop-side types present in the collection — every value of `type`
   *  except 'crop' and 'chemical' (which have their own dedicated tabs). Used to
   *  surface each custom "Other" type as its own tab in the UI. */
  async getCropSideTypes(): Promise<string[]> {
    if (!this.CropCollection) await this.init();
    const raw = await this.CropCollection.distinct('type', {
      type: { $nin: ['crop', 'chemical'], $exists: true, $ne: null },
    });
    // 'crop'/'chemical'/'other' are reserved (their own / the catch-all tab), so a
    // custom type using one of those names must not create a duplicate tab.
    const reserved = new Set(['crop', 'chemical', 'other']);
    return (raw as unknown[])
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .map(t => t.trim())
      .filter(t => !reserved.has(t.toLowerCase()));
  }

  // ─── READ (ALL) ────────────────────────────────────────────────────────────

  async getAllCrops(query?: {
    search?: string;
    sort?: CropListSort;
    page?: number;
    limit?: number;
    type?: CropType;
  } & CropListFilters): Promise<{crops: ICrop[]; totalCount: number; totalPages: number}> {
    try {
      if (!this.CropCollection) await this.init();

      const page = query?.page ?? 1;
      const limit = query?.limit ?? 50;
      const skip = (page - 1) * limit;

      const filter: any = {};

      // Filter by type if provided.
      // 'crop' includes documents where type is explicitly 'crop' OR type field doesn't exist (legacy data).
      // 'other' is a catch-all for anything that is NOT 'crop' and NOT 'chemical'.
      if (query?.type) {
        if (query.type === 'crop') {
          filter.$and = [
            ...(filter.$and || []),
            { $or: [{ type: 'crop' }, { type: { $exists: false } }] },
          ];
        } else if (query.type === 'other') {
          filter.$and = [
            ...(filter.$and || []),
            {
              $and: [
                { type: { $exists: true } },
                // Exclude every known/first-class type so "Other" holds only custom types.
                { type: { $nin: [...ALLOWED_CROP_TYPES] } },
              ],
            },
          ];
        } else {
          filter.type = query.type;
        }
      }

      if (query?.search) {
        const search = CropRepository.escapeRegex(query.search);
        filter.$or = [
          {name: {$regex: search, $options: 'i'}},
          {aliases: {$regex: search, $options: 'i'}},
          {'aliases.english_representation': {$regex: search, $options: 'i'}},
          {'aliases.native_representation': {$regex: search, $options: 'i'}},
        ];
      }

      // List filters from the AgriTech filter drawer; each one narrows the result further.
      const conditions: any[] = [];
      if (query?.aliases === 'with') {
        conditions.push({aliases: {$exists: true, $ne: []}});
      } else if (query?.aliases === 'without') {
        conditions.push({$or: [{aliases: {$exists: false}}, {aliases: {$size: 0}}]});
      }
      if (query?.image === 'with') {
        conditions.push({imageUrl: {$nin: [null, '']}});
      } else if (query?.image === 'without') {
        conditions.push({imageUrl: {$in: [null, '']}});
      }
      if (query?.status) conditions.push({status: query.status});
      // Language and region must match on the same alias.
      if (query?.language || query?.region) {
        const aliasMatch: Record<string, string> = {};
        if (query.language) aliasMatch.language = query.language;
        if (query.region) aliasMatch.region = query.region;
        conditions.push({aliases: {$elemMatch: aliasMatch}});
      }
      if (query?.updatedFrom || query?.updatedTo) {
        const range: Record<string, Date> = {};
        if (query.updatedFrom) range.$gte = new Date(query.updatedFrom);
        if (query.updatedTo) range.$lte = new Date(query.updatedTo);
        conditions.push({updatedAt: range});
      }
      if (conditions.length) filter.$and = [...(filter.$and || []), ...conditions];

      const sortMap: Record<CropListSort, Record<string, 1 | -1>> = {
        newest: {createdAt: -1},
        oldest: {createdAt: 1},
        name_asc: {name: 1},
        name_desc: {name: -1},
        updated_desc: {updatedAt: -1, name: 1},
        updated_asc: {updatedAt: 1, name: 1},
      };
      const sortStage = sortMap[query?.sort || 'name_asc'] || {name: 1};

      const totalCount = await this.CropCollection.countDocuments(filter);
      const crops = await this.CropCollection.find(filter)
        .sort(sortStage)
        .skip(skip)
        .limit(limit)
        .toArray();

      const totalPages = Math.ceil(totalCount / limit);

      const sanitizedCrops: ICrop[] = crops.map(crop => ({
        ...crop,
        _id: crop._id?.toString(),
        createdBy: crop.createdBy?.toString(),
        updatedBy: crop.updatedBy?.toString(),
      }));

      return {crops: sanitizedCrops, totalCount, totalPages};
    } catch (error: any) {
      throw new InternalServerError(`Failed to fetch crops: ${error.message}`);
    }
  }

  // ─── READ (BY ID) ──────────────────────────────────────────────────────────

  async getCropById(cropId: string): Promise<ICrop | null> {
    try {
      if (!this.CropCollection) await this.init();

      const crop = await this.CropCollection.findOne({_id: new ObjectId(cropId)});
      if (!crop) return null;

      return {
        ...crop,
        _id: crop._id?.toString(),
        createdBy: crop.createdBy?.toString(),
        updatedBy: crop.updatedBy?.toString(),
      } as ICrop;
    } catch (error: any) {
      throw new InternalServerError(`Failed to get entry: ${error.message}`);
    }
  }

  // ─── UPDATE ────────────────────────────────────────────────────────────────

  async updateCrop(
    id: string,
    updates: {
      name?: string;
      aliases?: (ICropAlias | string)[];
      status?: string;
      type?: CropType;
      crops?: string[];
      scientificName?: string | null;
      imageUrl?: string | null;
    },
    updatedBy: string,
  ): Promise<ICrop | null> {
    try {
      if (!this.CropCollection) await this.init();

      // name is immutable — silently ignore if sent
      const $set: any = {
        updatedAt: new Date(),
        updatedBy: new ObjectId(updatedBy),
      };

      if (updates.type !== undefined) {
        $set.type = updates.type;
      }

      // Scientific name: an empty/blank value clears it (stored as null); otherwise
      // store the trimmed value as entered (never title-cased).
      if (updates.scientificName !== undefined) {
        const trimmed = (updates.scientificName ?? '').trim();
        $set.scientificName = trimmed.length ? trimmed : null;
      }

      if (updates.status !== undefined) {
        $set.status = updates.status;
      }

      if (updates.crops !== undefined) {
        $set.crops = updates.crops;
      }

      // Image URL: a null/empty value clears it; otherwise store the public URL.
      if (updates.imageUrl !== undefined) {
        $set.imageUrl = updates.imageUrl ? updates.imageUrl : null;
      }

      // ── Alias conflict check ──────────────────────────────────────────────
      if (updates.aliases !== undefined) {
        // Chemicals keep exact casing; crops/other are title-cased. The type may not be
        // sent (manual alias edits) — fall back to the stored entry's type.
        const currentCrop = await this.CropCollection.findOne(
          {_id: new ObjectId(id)},
          {projection: {type: 1, name: 1, aliases: 1}},
        );
        const isChemical =
          updates.type !== undefined
            ? updates.type === 'chemical'
            : (currentCrop?.type ?? 'crop') === 'chemical';
        const norm = (v?: string) =>
          isChemical ? (v ?? '').trim() : CropRepository.toTitleCase(v);
        const normalizedAliases = updates.aliases.map(a => {
          if (typeof a === 'string') return norm(a);
          return {
            language: norm(a.language),
            region: norm(a.region),
            english_representation: norm(a.english_representation),
            native_representation: (a.native_representation ?? '').trim(),
            source_link: a.source_link?.trim() || undefined,
            page_number: a.page_number?.trim() || undefined,
            ...CropRepository.aliasMeta(a),
          };
        });

        // Only aliases this entry does not already have are checked against other
        // entries. Re-checking stored ones would block every save of an entry whose
        // existing data already overlaps another entry, even when nothing new collides.
        const checked = new Set(
          (currentCrop?.aliases ?? [])
            .map(a => CropRepository.getEnRepr(a).trim().toLowerCase())
            .filter(Boolean),
        );
        for (const alias of normalizedAliases) {
          const enRepr = CropRepository.getEnRepr(alias);
          if (!enRepr || checked.has(enRepr.trim().toLowerCase())) continue;
          checked.add(enRepr.trim().toLowerCase());
          const escaped = CropRepository.escapeRegex(enRepr);
          const regex = new RegExp(`^${escaped}$`, 'i');

          const conflict = await this.CropCollection.findOne({
            _id: {$ne: new ObjectId(id)},
            $or: [
              {name: regex},
              {aliases: regex},
              {'aliases.english_representation': regex},
              {'aliases.native_representation': regex},
            ],
          });

          if (conflict) {
            const conflictType = regex.test(conflict.name) ? 'a name' : 'an alias';
            throw new BadRequestError(
              `Cannot add alias "${enRepr}" — it already exists as ${conflictType} in "${conflict.name}".`,
            );
          }
        }

        const cropName = currentCrop?.name?.trim().toLowerCase() ?? '';
        const filteredAliases = normalizedAliases.filter(alias => {
          const enRepr = CropRepository.getEnRepr(alias);
          return !enRepr || enRepr !== cropName;
        });

        $set.aliases = filteredAliases;
      }

      const result = await this.CropCollection.findOneAndUpdate(
        {_id: new ObjectId(id)},
        {$set},
        {returnDocument: 'after'},
      );

      if (!result) return null;

      return {
        ...result,
        _id: result._id?.toString(),
        createdBy: result.createdBy?.toString(),
        updatedBy: result.updatedBy?.toString(),
      } as ICrop;
    } catch (error: any) {
      if (error instanceof BadRequestError) throw error;
      throw new InternalServerError(`Failed to update entry: ${error.message}`);
    }
  }

  // ─── DELETE ────────────────────────────────────────────────────────────────

  async deleteCrop(id: string): Promise<boolean> {
    try {
      if (!this.CropCollection) await this.init();

      const result = await this.CropCollection.deleteOne({_id: new ObjectId(id)});
      return result.deletedCount > 0;
    } catch (error: any) {
      throw new InternalServerError(`Failed to delete entry: ${error.message}`);
    }
  }

  // ─── FIND BY NAME OR ALIAS ─────────────────────────────────────────────────

  async findByNameOrAlias(cropName: string): Promise<ICrop | null> {
    try {
      if (!this.CropCollection) await this.init();

      const escaped = CropRepository.escapeRegex(cropName.trim());
      //const regex = new RegExp(`^${escaped}$`, 'i');
     // const regex = new RegExp(`\\b${escaped}\\b`, 'i');
      const regex = new RegExp(
            `(^|\\s*,\\s*)${escaped}(\\s*,\\s*|$)`,
            'i'
          );
      const crop = await this.CropCollection.findOne({
        $and: [
          {$or: [{type: 'crop'}, {type: {$exists: false}}]},
          {$or: [
            {name: regex},
            {aliases: regex},
            {'aliases.english_representation': regex},
            {'aliases.native_representation': regex},
          ]},
        ],
      });

      if (!crop) return null;

      return {
        ...crop,
        _id: crop._id?.toString(),
        createdBy: crop.createdBy?.toString(),
        updatedBy: crop.updatedBy?.toString(),
      } as ICrop;
    } catch (error: any) {
      throw new InternalServerError(`Failed to find entry by name or alias: ${error.message}`);
    }
  }

  // ─── FIND BY EXACT NAMES ───────────────────────────────────────────────────

  /** Entries whose name matches any of the given names, case-insensitively. */
  async findByNames(names: string[]): Promise<ICrop[]> {
    try {
      if (!this.CropCollection) await this.init();
      if (!names.length) return [];

      const crops = await this.CropCollection.find(
        {name: {$in: names.map(n => n.trim())}},
        {collation: {locale: 'en', strength: 2}},
      ).toArray();

      return crops.map(crop => ({
        ...crop,
        _id: crop._id?.toString(),
        createdBy: crop.createdBy?.toString(),
        updatedBy: crop.updatedBy?.toString(),
      })) as ICrop[];
    } catch (error: any) {
      throw new InternalServerError(`Failed to find entries by name: ${error.message}`);
    }
  }

  // ─── FIND CHEMICAL BY NAME OR ALIAS ────────────────────────────────────────

  async findChemicalByNameOrAlias(name: string): Promise<ICrop | null> {
    try {
      if (!this.CropCollection) await this.init();

      const escaped = CropRepository.escapeRegex(name.trim());
      //const regex = new RegExp(`^${escaped}$`, 'i');
      const regex = new RegExp(`\\b${escaped}\\b`, 'i');

      const crop = await this.CropCollection.findOne({
        $and: [
          {type: 'chemical'},
          {$or: [
            {name: regex},
            {'aliases.english_representation': regex},
          ]},
        ],
      });

      if (!crop) return null;

      return {
        ...crop,
        _id: crop._id?.toString(),
        createdBy: crop.createdBy?.toString(),
        updatedBy: crop.updatedBy?.toString(),
      } as ICrop;
    } catch (error: any) {
      throw new InternalServerError(`Failed to find chemical by name or alias: ${error.message}`);
    }
  }

  // ─── GET ALL NORMALISED CROPS (FOR DROPDOWN / REASSIGNMENT) ────────────────

  async getAllNormalisedCrops(): Promise<ICrop[]> {
    try {
      if (!this.CropCollection) await this.init();

      const crops = await this.CropCollection.find(
        { $or: [{ type: 'crop' }, { type: { $exists: false } }] },
        {
          projection: {
            _id: 1,
            name: 1,
            scientificName: 1,
            aliases: 1,
            type: 1,
          },
        },
      )
        .sort({ name: 1 })
        .toArray();

      return crops.map(crop => ({
        ...crop,
        _id: crop._id?.toString(),
      })) as ICrop[];
    } catch (error: any) {
      throw new InternalServerError(`Failed to fetch normalised crops: ${error.message}`);
    }
  }
}
