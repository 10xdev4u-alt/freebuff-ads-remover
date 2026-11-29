/**
 * Return corpus ad routes that the verifier never probed.
 *
 * A verifier run emits one probe per (webContents x route), so comparing raw
 * probe counts against the corpus hides a truncated route set once more than
 * one window is attached. Set membership is the only sound check.
 */
export function missingCorpusAds(report, corpusAds) {
  const probes = Array.isArray(report?.probes) ? report.probes : [];
  const probed = new Set(
    probes.filter((probe) => probe?.kind === 'ad').map((probe) => probe.route),
  );
  return corpusAds.filter((route) => !probed.has(route));
}
