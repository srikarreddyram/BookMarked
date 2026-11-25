import { QueryClient, useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { toast } from "sonner";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1, placeholderData: (prev: unknown) => prev },
  },
});

/** Local DB reads: a query keyed by name + args. */
export function useDbQuery<T>(key: QueryKey, fn: () => Promise<T>, enabled = true) {
  // "Nothing found" lookups return undefined, which TanStack Query rejects; store null instead.
  // Callers already treat the value as optional (data?.x / !data), so null behaves the same.
  return useQuery({ queryKey: key, queryFn: async () => ((await fn()) ?? null) as T, enabled });
}

/**
 * Local DB writes. Every mutation invalidates all cached reads: the DB is local
 * and fast, so correctness beats fine-grained cache bookkeeping.
 */
export function useDbMutation<A, R = unknown>(fn: (args: A) => Promise<R>, opts: { success?: string | ((r: R, a: A) => string) } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, a) => {
      qc.invalidateQueries();
      import("./social").then((m) => m.scheduleSync()).catch(() => {});
      if (opts.success) toast(typeof opts.success === "function" ? opts.success(r, a) : opts.success);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
  });
}
