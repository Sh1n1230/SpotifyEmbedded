/**
 * Spotify の一時的な障害（502・503・504）の再試行。静的モードだけで使う。
 *
 * 定期実行は数時間おきなので、一瞬の障害で1回落ちると次まで古いままになる（実測で 300 回に 2 回、
 * currently-playing だけが 503 を返した）。ライブAPIは待つ分だけ応答が遅れ、次のリクエストですぐ取り直せるので使わない。
 * 429 は Retry-After に従う（client.ts）ので対象外。時間切れ・接続の失敗は、すでに長く待っていることがあるので対象外。
 */
import { SpotifyApiError } from '../spotify/errors.js';
import { forLog } from '../util/log.js';

export const SPOTIFY_RETRY_DELAY_MS = 3_000;

const TRANSIENT_STATUSES = new Set([502, 503, 504]);

/** 一時的な障害なら、少し待って1回だけやり直す。2回目の失敗と、それ以外の失敗はそのまま投げる。 */
export async function retryTransientSpotifyError<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (err) {
    if (!(err instanceof SpotifyApiError) || !TRANSIENT_STATUSES.has(err.status)) throw err;
    console.warn(`[generate] ${SPOTIFY_RETRY_DELAY_MS / 1000} 秒後に1回だけ再試行します: ${forLog(err.message)}`);
    await new Promise((resolve) => setTimeout(resolve, SPOTIFY_RETRY_DELAY_MS));
    return task();
  }
}
