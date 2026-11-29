/**
 * Official source URLs used by the Ask Dr. Vandana evidence tests, plus the one validation routine shared by
 * the deterministic unit tests (injected fetch) and the live link check (`npm run test:network`).
 * The unit suite never touches the network; the live check is an explicit command, never silently skipped.
 */
export const PILOT_SOURCE_URLS = [
  "https://www.who.int/news-room/questions-and-answers/item/stress",
  "https://www.who.int/news-room/fact-sheets/detail/depression",
  "https://www.who.int/news-room/fact-sheets/detail/mental-health-strengthening-our-response",
  "https://www.nimh.nih.gov/health/topics/psychotherapies",
] as const;

export const PHASE4_SOURCE_URLS = [
  "https://www.nimh.nih.gov/health/topics/anxiety-disorders",
  "https://medlineplus.gov/anxiety.html",
  "https://www.cdc.gov/emotional-well-being/about/index.html",
  "https://www.nimh.nih.gov/health/topics/caring-for-your-mental-health",
  "https://www.cdc.gov/mental-health/about/index.html",
  "https://www.nimh.nih.gov/health/topics/coping-with-traumatic-events",
  "https://www.nccih.nih.gov/health/meditation-and-mindfulness-what-you-need-to-know",
] as const;

export const PILOT_FINAL_HOST = /who\.int|nih\.gov/;
export const PHASE4_FINAL_HOST = /nih\.gov|cdc\.gov|medlineplus\.gov/;

export const SOURCE_FETCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; DrVandanaEvidenceVerification/1.0; educational source review)",
  Accept: "text/html,application/xhtml+xml",
};

export type SourceUrlFetch = (
  url: string,
  init: { method: "GET"; redirect: "follow"; headers: Record<string, string> },
) => Promise<{ ok: boolean; status: number; url: string }>;

export type SourceUrlCheck = { url: string; ok: boolean; reason?: string };

/** The same assertions the tests always made: a successful response whose final URL is an official host. */
export async function validateSourceUrl(
  url: string,
  finalHost: RegExp,
  fetchImpl: SourceUrlFetch,
): Promise<SourceUrlCheck> {
  const response = await fetchImpl(url, { method: "GET", redirect: "follow", headers: SOURCE_FETCH_HEADERS });
  if (!response.ok) {
    return { url, ok: false, reason: `returned ${response.status}` };
  }
  if (!finalHost.test(response.url)) {
    return { url, ok: false, reason: `final URL ${response.url} is not an official host` };
  }
  return { url, ok: true };
}
