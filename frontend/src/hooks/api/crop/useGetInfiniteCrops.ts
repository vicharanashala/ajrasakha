import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { CropService } from "../../services/cropService";

const cropService = new CropService();

interface UseGetInfiniteCropsParams {
  search?: string;
  limit?: number;
  type?: string;
}

export const useGetInfiniteCrops = ({
  search = "",
  limit = 50,
  type,
}: UseGetInfiniteCropsParams = {}) => {
  return useInfiniteQuery({
    // Prefixed with "crops" so the existing crop mutations invalidate it.
    queryKey: ["crops", "infinite", search, limit, type],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      return await cropService.getAllCrops({
        search,
        page: pageParam,
        limit,
        sort: "name_asc",
        type,
      });
    },
    getNextPageParam: (lastPage, _allPages, lastPageParam) =>
      lastPage && lastPageParam < lastPage.totalPages
        ? lastPageParam + 1
        : undefined,
    placeholderData: keepPreviousData,
  });
};
