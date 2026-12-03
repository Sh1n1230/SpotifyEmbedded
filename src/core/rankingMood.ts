/**
 * ランキング全体のムード文と、その「失効」の判定。
 *
 * ランキングは数週間〜1年の集計なので、取得のたびに LLM を呼ぶのは無駄。
 * かといって TTL で切ると、何も変わっていないのに期限で呼び直し、逆に
 * 大きく変わっても期限まで古い文が残る。どちらも時間を基準にしているのが原因。
 *
 * そこでムード文を「ランキングの中身」に結びつける。生成時点の上位曲の顔ぶれを
 * 根拠（track_ids）として一緒に持ち、今の顔ぶれがそこから十分に入れ替わった
 * ときだけ作り直す。
 *
 * - 根拠にするのは表示している上位曲（--count の件数）。見せていない曲で文の中身が決まると、
 *   カードと文が食い違う。件数が違えば別の記録として扱う（generate は件数ごとに記録を持つ）。
 * - 生成時点から 1/3 以上が入れ替わったら作り直す（RANKING_MOOD_REFRESH_DENOMINATOR）。件数が変えられるので、
 *   曲数ではなく割合で決める。
 * - 順位の入れ替わりは無視する（集合として比べる）。好みの傾向は変わらない。
 * - 比較対象は「前回見た顔ぶれ」ではなく「生成時点の顔ぶれ」。少しずつの変化も
 *   積み重なればいずれ閾値を超え、再生成される。
 * - モデルかプロンプトの版が変わったら、顔ぶれが同じでも作り直す。
 * - 使うのは静的モードだけ（ライブAPIはランキングを扱わない）。記録は呼び出し側の
 *   generate が snapshot.json に持ち越す。
 */
import { generateRankingMood, RANKING_MOOD_PROMPT_VERSION } from '../llm/moodGenerator.js';
import { currentLlmModel } from '../llm/settings.js';
import { isMoodCurrent } from './mood.js';
import { rangeLabelJa } from './topTracksParams.js';
import type { MoodResult, TopTrackEntry, TopTracksRange } from '../types/index.js';

/** 根拠の曲のうち、1/この数 以上が新顔になったら作り直す（3 なら 1/3）。 */
export const RANKING_MOOD_REFRESH_DENOMINATOR = 3;

/** 表示件数 count のとき、作り直しに至る新顔の数（count の 1/3 以上の最小の整数。3曲なら1、5曲なら2、10曲なら4）。 */
export function rankingMoodRefreshThreshold(count: number): number {
  return Math.ceil(count / RANKING_MOOD_REFRESH_DENOMINATOR);
}

export interface RankingMoodRecord {
  range: TopTracksRange;
  /** 根拠にした表示件数（--count）。実際の track_ids はこれより少ないことがある（上位曲が足りないとき） */
  count: number;
  /** 生成時点の上位曲ID（順位順）。 */
  track_ids: string[];
  mood: MoodResult;
  /** 生成時点の RANKING_MOOD_PROMPT_VERSION。これが導入される前の記録には無い */
  prompt_version?: number;
}

function basisOf(tracks: TopTrackEntry[], count: number): string[] {
  return tracks.slice(0, count).map((t) => t.id);
}

/**
 * 前回のムード文が今のランキングにもまだ当てはまるか。
 *
 * 数えるのは「今の上位曲のうち、生成時点の根拠に無い曲」だけで、割合や件数の差は見ない:
 * - 今の上位曲が少ない（新しいアカウント・ほとんど聴いていない期間で count 曲に満たない）ときは、
 *   新顔が閾値（rankingMoodRefreshThreshold）に届くまで作り直さない。曲が減っただけ（新顔 0）なら使い回す。
 *   材料が減った状態で作り直しても、前より良い文にはならないため
 * - 前回の根拠が少なかった場合は、曲が増えて新顔が閾値に届いた時点で作り直す（材料が増えたので作り直す価値がある）
 * - 閾値は根拠の件数 count で決める（今の曲数ではない）。曲が少ない間に閾値が下がって作り直しが続かないように
 */
export function isRankingMoodFresh(
  previous: RankingMoodRecord | null,
  range: TopTracksRange,
  count: number,
  trackIds: string[]
): boolean {
  if (!previous || previous.range !== range || previous.count !== count || trackIds.length === 0) return false;
  if (!isMoodCurrent(previous.mood, previous.prompt_version, RANKING_MOOD_PROMPT_VERSION)) return false;
  const before = new Set(previous.track_ids);
  const newcomers = trackIds.filter((id) => !before.has(id)).length;
  return newcomers < rankingMoodRefreshThreshold(count);
}

/**
 * 前回の結果を使い回せればそのまま返し、そうでなければ生成する。
 * LLM の要否（設定の有無・skipMood）は呼び出し側で判断してから呼ぶこと。
 */
export async function resolveRankingMood(
  range: TopTracksRange,
  tracks: TopTrackEntry[],
  /** 根拠にする上位曲の数（表示件数） */
  count: number,
  previous: RankingMoodRecord | null,
  /** force: 顔ぶれが変わっていなくても作り直す（generate --refresh-ranking-mood）。失敗したら前回を残すのは同じ */
  options: { force?: boolean } = {}
): Promise<RankingMoodRecord | null> {
  const trackIds = basisOf(tracks, count);
  if (trackIds.length === 0) return null;
  if (!options.force && isRankingMoodFresh(previous, range, count, trackIds)) return previous;

  try {
    const text = await generateRankingMood({
      periodLabel: rangeLabelJa(range),
      tracks: tracks.slice(0, count),
    });
    return {
      range,
      count,
      track_ids: trackIds,
      mood: { text, generated_at: new Date().toISOString(), model: currentLlmModel() },
      prompt_version: RANKING_MOOD_PROMPT_VERSION,
    };
  } catch (err) {
    console.error(
      '[mood] ランキングのムード文を更新できませんでした:',
      err instanceof Error ? err.message : err
    );
    // 好みの傾向はゆっくり変わるので、古い文でも無いよりよい。
    // 根拠は更新しないので、次回また作り直しを試みる。
    return previous?.range === range && previous.count === count ? previous : null;
  }
}
