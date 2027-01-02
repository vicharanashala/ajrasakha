/**
 * Prefix tree (trie) for fast, case-insensitive autocomplete.
 *
 * Each inserted key is stored character by character; the value is attached to
 * the node where the key ends. A prefix lookup walks down to the prefix's node
 * (O(prefix length)) and then collects values from that subtree.
 */
class TrieNode<T> {
  children = new Map<string, TrieNode<T>>();
  /** Values whose key ends exactly at this node. */
  values: T[] = [];
}

export class Trie<T> {
  private root = new TrieNode<T>();

  private static normalize(key: string): string {
    return key.trim().toLowerCase();
  }

  /** Store `value` under `key`. Empty keys are ignored. */
  insert(key: string, value: T): void {
    const word = Trie.normalize(key);
    if (!word) return;

    let node = this.root;
    for (const ch of word) {
      let next = node.children.get(ch);
      if (!next) {
        next = new TrieNode<T>();
        node.children.set(ch, next);
      }
      node = next;
    }
    node.values.push(value);
  }

  /**
   * Values whose key starts with `prefix`, shortest keys first (closest
   * matches on top), at most `limit` of them. `getId` drops duplicates when the
   * same value was inserted under several keys (e.g. first name and email).
   */
  search(prefix: string, limit = 8, getId?: (value: T) => string): T[] {
    const word = Trie.normalize(prefix);
    if (!word) return [];

    let node: TrieNode<T> | undefined = this.root;
    for (const ch of word) {
      node = node.children.get(ch);
      if (!node) return [];
    }

    const results: T[] = [];
    const seen = new Set<string>();

    // Breadth-first, so shorter completions come before longer ones.
    const queue: TrieNode<T>[] = [node];
    for (let i = 0; i < queue.length && results.length < limit; i++) {
      const current = queue[i];
      for (const value of current.values) {
        const id = getId?.(value);
        if (id !== undefined) {
          if (seen.has(id)) continue;
          seen.add(id);
        }
        results.push(value);
        if (results.length >= limit) break;
      }
      for (const child of current.children.values()) queue.push(child);
    }

    return results;
  }
}
