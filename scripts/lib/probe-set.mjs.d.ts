export interface ProbeLike {
  kind?: string | null | undefined;
  route?: string | null | undefined;
}

export interface ReportLike {
  probes?: readonly ProbeLike[] | null;
}

/** Corpus ad routes absent from the report's ad-kind probe routes. */
export function missingCorpusAds(
  report: ReportLike | null | undefined,
  corpusAds: readonly string[],
): string[];
