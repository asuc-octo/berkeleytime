import { Logger } from "tslog";

import { HttpResponse } from "@repo/sis-api/courses";

import { PullerError, errorDetails } from "../../shared/errors";
import { runWithRetries } from "../../shared/retry";

export async function fetchPaginatedData<
  T,
  R,
  API extends Record<string, (...args: any[]) => Promise<HttpResponse<any>>>,
  Method extends keyof API,
>(
  logger: Logger<unknown>,
  api: API,
  termIds: string[] | null,
  method: Method,
  headers: Record<string, string>,
  responseProcessor: (data: Awaited<ReturnType<API[Method]>>["data"]) => R[],
  itemFilter: (item: R) => boolean,
  itemProcessor: (item: R) => T
): Promise<T[]> {
  const results: T[] = [];
  const queryBatchSize = 50;
  let page = 1;
  let totalErrorCount = 0;

  const failedPages: { page: number; failure: PullerError }[] = [];

  const fetchPage = (params: Record<string, string>) =>
    runWithRetries(async () => {
      const response = await api[method](params, { headers });
      return responseProcessor(await response.json());
    }, 500);

  const fetchBatch = async (termId?: string) => {
    const promises = [];
    let errorCount = 0;

    for (let i = 0; i < queryBatchSize; i++) {
      const params: Record<string, string> = {
        "page-number": (page + i).toString(),
        "page-size": "50",
      };
      if (termId) {
        params["term-id"] = termId;
      }

      const pageNumber = page + i;

      promises.push(
        fetchPage(params).catch((failure: PullerError) => {
          if (failure.httpStatus === 404) return [];
          logger.warn({
            event: "sis.page.failed",
            termId,
            page: pageNumber,
            ...errorDetails(failure),
          });
          failedPages.push({ page: pageNumber, failure });
          errorCount++;
          return [];
        })
      );
    }

    const batchResults = await Promise.all(promises);
    const flattenedResults = batchResults.flat();

    return [flattenedResults, errorCount] as const;
  };

  const processBatch = async (termId?: string) => {
    const [batchData, errorCount] = await fetchBatch(termId);
    if (batchData.length === 0) return false;

    const transformedData = batchData.reduce((acc, item, index) => {
      try {
        if (itemFilter(item)) {
          const processedItem = itemProcessor(item);
          acc.push(processedItem);
        }
      } catch (error) {
        totalErrorCount++;
        logger.error({
          event: "sis.record.skipped",
          termId,
          index,
          ...errorDetails(error),
        });
      }
      return acc;
    }, [] as T[]);

    results.push(...transformedData);
    page += queryBatchSize;

    return errorCount < queryBatchSize / 10; // allow 10% error rate
  };

  for (const termId of termIds?.length ? termIds : [undefined]) {
    if (termId) logger.info(`Fetching for term ${termId}`);
    page = 1;
    let hasMoreData = true;
    while (hasMoreData) {
      hasMoreData = await processBatch(termId);
    }
  }

  logger.warn(`Total errors encountered: ${totalErrorCount}`);

  if (failedPages.length > 0) {
    throw new AggregateError(
      failedPages.map(({ failure }) => failure),
      `Incomplete fetch: ${failedPages.length} page(s) failed: ${failedPages.map(({ page }) => page).join(", ")}`
    );
  }

  return results;
}
