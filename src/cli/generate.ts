/**
 * 静的成果物の生成（サーバー不要モードの本体）。
 *
 * GitHub Actions から定期実行し、出力を公開ブランチへ push して
 * GitHub Pages で配信することを想定している。
 *
 * JSON はライブAPIと完全に同じスキーマ（src/types/index.ts）なので、
 * 利用側は fetch 先のURLを差し替えるだけで静的↔ライブを行き来できる。
 * カードと同じ「最後に聴いた曲」は、スキーマを変えないよう last-played.json に分けて書く。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { toYaml } from '../core/yaml.js';

import {
  collectNowPlaying,
  collectRecentlyPlayed,
  collectTopTracks,
  type RecentlyPlayed,
} from '../core/collect.js';
import { MOOD_PROMPT_VERSION } from '../llm/moodGenerator.js';
import { resolveRankingMood, type RankingMoodRecord } from '../core/rankingMood.js';
import { retryTransientSpotifyError } from './retry.js';
import { llmKeyNotice, resolveLlm } from '../llm/settings.js';
import { missingAuthValues } from '../authStore.js';
import { isTopTracksRange } from '../core/topTracksParams.js';
import { VERSION } from '../version.js';
import { toMoodResult } from '../core/mood.js';
import { forLog } from '../util/log.js';
import { renderNowPlayingCard, type PlaybackState } from '../render/card.js';
import { renderRankingCard } from '../render/ranking.js';
import { renderEmbedPage } from '../render/page.js';
import { albumArtAtSize, fetchImageDataUri } from '../render/image.js';
import type {
  MoodResult,
  NowPlayingResponse,
  TopTrackEntry,
  TopTracksLimit,
  TopTracksRange,
  TopTracksResponse,
  TrackSummary,
} from '../types/index.js';

export interface GenerateOptions {
  outDir: string;
  /** ランキングの表示件数（1〜50） */
  count: number;
  /**
   * 別に書き出すランキングの表示件数（1〜50、count と重複しない）。件数 n ごとに ranking-top<n>.svg（-light）を書く。
   * ranking.svg（count 件）を貼った場所はそのままに、別の場所へ件数の違う画像を貼るためのもの。省略すると無し
   */
  extraCounts?: number[];
  /** 集計期間（short_term | medium_term | long_term） */
  range: TopTracksRange;
  /** Spotify から取得する件数（10 / 30 / 50） */
  limit: TopTracksLimit;
  /** 'dark' | 'light' | 'both' */
  theme: 'dark' | 'light' | 'both';
  /** ムード生成をスキップする（LLM設定なしで動かす） */
  skipMood: boolean;
  /** iframe 用ページ（index.html）のランキングの表示件数（1〜50）。省略すると count と同じ */
  pageCount?: number;
  /** ランキングのムード文を、顔ぶれの変化に関係なく作り直す */
  refreshRankingMood?: boolean;
  /**
   * 検索エンジンに載せてよい。既定（false）では index.html に noindex を入れ、robots.txt（Disallow: /）を書く。
   * 聴いている曲の履歴が検索結果に出るのを、明示的に選んだときだけにする。
   */
  allowIndexing?: boolean;
}

/**
 * 静的モード専用の状態ファイル。
 *
 * Spotify は停止中だと何も返さないため、これが無いと生成物が
 * 「再生していません」ばかりになる。前回の観測結果を持ち越して
 * 「最後に聴いていた曲」として見せるために使う。
 * 公開APIのスキーマを汚さないよう、別ファイルに分けている。
 */
interface Snapshot {
  state: PlaybackState;
  track: TrackSummary | null;
  mood: MoodResult | null;
  /** mood の生成時点の MOOD_PROMPT_VERSION。これが導入される前のスナップショットと、mood が無いときは無い */
  mood_prompt_version?: number;
  /** その曲を「再生中」として最後に観測した時刻（履歴由来なら聴き終えた時刻） */
  observed_at: string;
  /**
   * ランキングのムード文と、その生成時点の上位曲。表示件数（count・extraCounts・pageCount）ごとに1つ。Actions の実行ごとに
   * LLM を呼ばないよう、顔ぶれが変わるまでここから使い回す。
   * これが導入される前のスナップショットには無い（v1.9 以前の単一の ranking_mood は根拠が上位10曲固定で、
   * 件数ごとの記録に当てはまらないので読まない。1回作り直すだけで済む）。
   * ムード文を作らない回（--no-mood・LLM 未設定・上位曲が0件・ランキングの取得の失敗）でも、前回の記録を
   * そのまま残す（表示には使わない）。消すと、次の通常の実行で LLM を呼び直すことになる。
   */
  ranking_moods?: RankingMoodRecord[];
  /** このファイルの形の版（SNAPSHOT_SCHEMA_VERSION）。これが導入される前のスナップショットには無い（1 として読む） */
  schema_version?: number;
  /** 書いた generate の版（package.json の version）。不具合の切り分け用で、読むときの分岐には使わない */
  generator_version?: string;
}

/**
 * state が 'recent' のとき、どこから決めたか。ログを分けるためだけに使うので、snapshot.json には書かない。
 * history = 今回の再生履歴、carried = 前回のスナップショットを引き継いだ。
 */
type RecentSource = 'history' | 'carried';

const SNAPSHOT_FILE = 'snapshot.json';

/**
 * snapshot.json の形の版。読めない形に変えるときに上げる。自分より新しい版のファイルは形が分からないので
 * 読まずに作り直す（古い generate に戻したときに、新しい形を誤って解釈しない）。
 */
export const SNAPSHOT_SCHEMA_VERSION = 1;

const ROBOTS_FILE = 'robots.txt';
/**
 * すべてのクローラーに、すべてのパスを辿らせない。robots.txt はホストの直下でだけ効くので、
 * GitHub Pages のプロジェクトサイト（<user>.github.io/<repo>/）では効かない（独自ドメインやユーザーサイトの直下では効く）。
 * そのため index.html には noindex も入れる。JSON・SVG には入れられないので、README に注意を書いている。
 */
const ROBOTS_TXT = 'User-agent: *\nDisallow: /\n';

/**
 * last-played.json / .yaml の中身。静的モード専用で、ライブAPIには無い。
 *
 * now-playing.json は Actions の実行時点の生の応答なので、停止中はほぼ track: null になる。
 * こちらは SVG・index.html と同じ曲（snapshot）を返す。
 * - 再生中: 再生中の曲。played_at は取得時刻
 * - 停止中: 最後に聴いた曲。played_at は聴き終えた時刻（履歴由来）か、
 *   前回の実行で再生中と観測した時刻（引き継ぎ）
 * - 履歴も前回データも無い: すべて null
 */
export interface LastPlayed {
  track: TrackSummary | null;
  mood: MoodResult | null;
  played_at: string | null;
}

export async function generate(options: GenerateOptions): Promise<void> {
  // 取得を始める前に、足りない値をまとめて知らせる（出力先のフォルダも作らない）
  const missing = missingAuthValues();
  if (missing.length > 0) {
    throw new Error(`Spotify の設定が見つかりません: ${missing.join(', ')}。\`npm run setup\` を実行してください。`);
  }

  // Spotify が返すのは最大 limit 件なので、それより多くは表示できない。指定と結果が食い違うまま続けず、取得の前に知らせる
  const pageCount = options.pageCount ?? options.count;
  const extraCounts = options.extraCounts ?? [];
  // 件数ごとにファイル名とムード文の記録が1つなので、重複は受け付けない（CLI でも弾くが、generate を直接呼ぶ spec のために）
  if (new Set([options.count, ...extraCounts]).size !== extraCounts.length + 1) {
    throw new Error('--extra-counts には --count と異なる件数を、重複なく指定してください。');
  }
  // 1つ目が ranking.svg（count 件）。top-tracks.json のムード文もこれ
  const rankingCounts = [options.count, ...extraCounts];
  // ムード文は、画像と iframe 用ページの件数ごとに、そこに出す曲から作る（ページだけの件数もある。重複は1つ）
  const moodCounts = [...new Set([...rankingCounts, pageCount])];
  for (const [flag, value] of [
    ['--count', options.count],
    ['--page-count', pageCount],
    ...extraCounts.map((n) => ['--extra-counts', n] as const),
  ] as const) {
    if (value > options.limit) {
      throw new Error(
        `${flag} ${value} は --limit ${options.limit} を超えています。${flag} を ${options.limit} 以下にするか、--limit を上げてください。`
      );
    }
  }

  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });

  const llm = options.skipMood ? null : resolveLlm();
  if (llm?.kind === 'unconfigured') console.log('LLM が未設定のため、ムード文なしで生成します');
  if (llm?.kind === 'invalid') console.warn(`LLM の設定に誤りがあるため、ムード文なしで生成します: ${llm.problem}`);
  const notice = llm ? llmKeyNotice() : null;
  if (notice) console.log(notice);
  const wantMood = llm?.kind === 'ready';

  const previous = readSnapshot(outDir);

  console.log('Spotify からデータを取得しています...');
  // ランキングは数週間〜1年の集計なので、1回取れなくても前回の値で困らない。取れていた now-playing まで捨てない
  let rankingError: unknown = null;
  const [nowPlaying, fetchedTopTracks] = await Promise.all([
    timed('再生状況', () =>
      retryTransientSpotifyError(() =>
        collectNowPlaying({
          bypassCache: true,
          skipMood: options.skipMood,
          // 前回と同じ曲を再生中なら、前回のムード文を使う（LLM を呼ばず、文も実行ごとに変わらない）
          knownMood: previous?.track && previous.mood
            ? { trackId: previous.track.id, mood: previous.mood, promptVersion: previous.mood_prompt_version }
            : null,
        })
      )
    ),
    // ランキングのムード文は snapshot.json を根拠に下で決める
    timed('ランキング', () =>
      retryTransientSpotifyError(() => collectTopTracks({ range: options.range, limit: options.limit }))
    ).catch((err: unknown) => {
      rankingError = err;
      return null;
    }),
  ]);
  if (!fetchedTopTracks) {
    const reason = rankingError instanceof Error ? rankingError.message : String(rankingError);
    console.warn(`[generate] ランキングを取得できませんでした。ランキングのファイルは前回のまま残します: ${forLog(reason)}`);
    // Actions では実行の一覧に注記として出す（ジョブは成功のまま。再生状況は更新できているため）
    if (process.env['GITHUB_ACTIONS']) console.log(`::warning title=ランキングを取得できませんでした::${forLog(reason)}`);
  }
  // iframe 用ページには、取れなかった回も前回のランキングを出す（無ければランキングなし）
  const topTracks = fetchedTopTracks ?? readPreviousTopTracks(outDir);

  // ランキングのジャケ写は曲の一覧だけで決まるので、ここで取りに行き、下の再生履歴・ムード文の LLM の待ちと重ねる。
  // 失敗は null（プレースホルダ）になるだけで投げない（fetchImageDataUri）
  const rankingArtsPending = timed('ランキングのジャケ写', () =>
    fetchRankingArts(fetchedTopTracks?.tracks ?? [], rankingCounts)
  );

  // 再生履歴（停止中だけ）とランキングのムード文は互いに独立なので並行させる。どちらも LLM を呼びうる
  const [recent, rankingMoodResult] = await Promise.all([
    // 停止中は、前回の観測より後に聴き終えた曲がないかを履歴で確かめる
    nowPlaying.is_playing
      ? Promise.resolve(null)
      : timed('再生履歴', () =>
          collectRecentlyPlayed({
            skipMood: options.skipMood,
            previous: previous?.track
              ? {
                  trackId: previous.track.id,
                  mood: previous.mood,
                  promptVersion: previous.mood_prompt_version,
                  observedAt: previous.observed_at,
                }
              : null,
          })
        ),
    fetchedTopTracks && wantMood && fetchedTopTracks.tracks.length > 0
      ? timed('ランキングのムード文', () =>
          Promise.all(
            moodCounts.map((count) =>
              resolveRankingMood(
                fetchedTopTracks.range,
                fetchedTopTracks.tracks,
                count,
                previous?.ranking_moods?.find((record) => record.count === count) ?? null,
                { force: options.refreshRankingMood === true }
              )
            )
          )
        )
      : Promise.resolve(undefined),
  ]);

  // 記録（snapshot に残すもの）と、今回表示するものを分ける。作らない回・作れない回は記録を前回のまま残し、表示しない。
  // 作った回は今回の件数の分だけ残す（指定から外した件数の記録は捨てる）
  let rankingMoods: RankingMoodRecord[] = previous?.ranking_moods ?? [];
  const shownRankingMoods = new Map<number, MoodResult | null>();
  if (fetchedTopTracks && rankingMoodResult !== undefined) {
    rankingMoods = rankingMoodResult.filter((record) => record !== null);
    moodCounts.forEach((count, i) => shownRankingMoods.set(count, rankingMoodResult[i]?.mood ?? null));
    fetchedTopTracks.mood = shownRankingMoods.get(options.count) ?? null;
  }

  const resolved = resolveSnapshot(nowPlaying, recent, previous);
  const snapshot: Snapshot = {
    ...resolved.snapshot,
    ...moodPromptVersion(resolved.snapshot.mood, previous),
    ranking_moods: rankingMoods,
    schema_version: SNAPSHOT_SCHEMA_VERSION,
    generator_version: VERSION,
  };
  logState(snapshot, resolved.source, shownRankingMoods);

  // ジャケ写は SVG に焼き込むため data URI 化する（GitHub の camo 対策）。カードの曲は snapshot が決まってから分かる
  const cardArtUrl = snapshot.track?.album_art_url;
  const [cardArt, rankingArts] = await Promise.all([
    cardArtUrl ? timed('ジャケ写', () => fetchImageDataUri(albumArtAtSize(cardArtUrl, 300))) : Promise.resolve(null),
    rankingArtsPending,
  ]);

  const outputs = new Map<string, string>();
  const themes = options.theme === 'both' ? (['dark', 'light'] as const) : ([options.theme] as const);

  for (const theme of themes) {
    const suffix = theme === 'light' ? '-light' : '';

    write(
      outputs,
      `now-playing${suffix}.svg`,
      renderNowPlayingCard({
        state: snapshot.state,
        track: snapshot.track,
        mood: snapshot.mood,
        since: snapshot.observed_at,
        // 数時間おきの生成なので、再生中でも「いつの情報か」を見出しに出す
        observedTime: true,
        now: nowPlaying.fetched_at,
        artDataUri: cardArt,
        theme,
      })
    );

    // 取れなかった回は書かない（前回のファイルがそのまま残る。空のランキングで上書きしない）
    if (fetchedTopTracks) {
      for (const count of rankingCounts) {
        write(
          outputs,
          `${rankingFileBase(count, options.count)}${suffix}.svg`,
          renderRankingCard({
            tracks: fetchedTopTracks.tracks,
            fetchedAt: fetchedTopTracks.fetched_at,
            range: fetchedTopTracks.range,
            mood: shownRankingMoods.get(count) ?? null,
            count,
            artDataUris: rankingArts.get(count) ?? [],
            theme,
          })
        );
      }
    }
  }

  // データ（ライブAPIと同一スキーマ）
  write(outputs, 'now-playing.json', JSON.stringify(nowPlaying, null, 2) + '\n');
  write(outputs, 'now-playing.yaml', toYaml(nowPlaying));
  if (fetchedTopTracks) {
    write(outputs, 'top-tracks.json', JSON.stringify(fetchedTopTracks, null, 2) + '\n');
    write(outputs, 'top-tracks.yaml', toYaml(fetchedTopTracks));
  }

  // カードと同じ「最後に聴いた曲」（now-playing.json のスキーマは変えない）
  const lastPlayed = snapshotToLastPlayed(snapshot);
  write(outputs, 'last-played.json', JSON.stringify(lastPlayed, null, 2) + '\n');
  write(outputs, 'last-played.yaml', toYaml(lastPlayed));

  // ページのムード文は、ページに出す件数のもの。ランキングを取れなかった回は、その件数の前回の記録を使う
  const pageMood =
    pageCount === options.count
      ? (topTracks?.mood ?? null)
      : fetchedTopTracks
        ? (shownRankingMoods.get(pageCount) ?? null)
        : (rankingMoods.find((r) => r.count === pageCount && r.range === topTracks?.range)?.mood ?? null);

  // iframe 用ページ（ホバー・Spotifyリンクが効く）。both のときはライトを -light に分ける
  // （SVG と同じ命名）。単独指定のときは今までどおり index.html だけ
  for (const theme of themes) {
    write(
      outputs,
      theme === 'light' && options.theme === 'both' ? 'index-light.html' : 'index.html',
      renderEmbedPage({
        nowPlaying: snapshotToResponse(snapshot, nowPlaying),
        topTracks: topTracks ? { ...topTracks, mood: pageMood } : null,
        state: snapshot.state,
        since: snapshot.observed_at,
        observedTime: true,
        now: nowPlaying.fetched_at,
        noindex: options.allowIndexing !== true,
        theme,
        rankingCount: pageCount,
      })
    );
  }

  if (options.allowIndexing !== true) write(outputs, ROBOTS_FILE, ROBOTS_TXT);
  else removeOwnRobots(outDir);

  write(outputs, SNAPSHOT_FILE, JSON.stringify(snapshot, null, 2) + '\n');

  flushOutputs(outDir, outputs);
  console.log(`\n生成しました: ${outDir}`);
  if (!process.env['CI']) {
    console.log('  README には now-playing.svg（ライトテーマは -light）、Web サイトには index.html を iframe で貼れます。');
    console.log('  貼り方: https://github.com/Sh1n1230/SpotifyEmbedded#4-埋め込みコードの配置');
  }
  writeStepSummary(snapshot, previous, shownRankingMoods, fetchedTopTracks !== null);
}

/** ランキング SVG のファイル名（拡張子とテーマの接尾辞を除く）。--count の件数は ranking、それ以外は ranking-top<n> */
export function rankingFileBase(count: number, mainCount: number): string {
  return count === mainCount ? 'ranking' : `ranking-top${count}`;
}

/** ムード文の行の見出し。件数が1つなら今までどおり件数を付けない */
function rankingMoodLabel(count: number, moods: Map<number, MoodResult | null>): string {
  return moods.size > 1 ? `ランキングのムード文（上位${count}曲）` : 'ランキングのムード文';
}

/** 以前の実行が書いた robots.txt を消す（--index に切り替えたとき）。利用者が自分で置いた別の内容のものは触らない。 */
function removeOwnRobots(outDir: string): void {
  const path = join(outDir, ROBOTS_FILE);
  try {
    if (existsSync(path) && readFileSync(path, 'utf8') === ROBOTS_TXT) rmSync(path);
  } catch (err) {
    console.warn('[generate] %s を消せませんでした:', ROBOTS_FILE, err instanceof Error ? err.message : err);
  }
}

/**
 * 前回の実行が書いた top-tracks.json。ランキングを取得できなかった回に、iframe 用ページへ前回のランキングを出すために読む。
 * 無い・壊れている・形が違うときは null（ページはランキングなしになる）。
 */
function readPreviousTopTracks(outDir: string): TopTracksResponse | null {
  const path = join(outDir, 'top-tracks.json');
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<TopTracksResponse> | null;
    if (!parsed || !isTopTracksRange(parsed.range) || typeof parsed.fetched_at !== 'string') return null;
    if (!Array.isArray(parsed.tracks) || !parsed.tracks.every(isRankingEntry)) return null;
    return parsed as TopTracksResponse;
  } catch {
    return null;
  }
}

/** 描画に使う項目が揃ったランキングの行か */
function isRankingEntry(value: unknown): boolean {
  if (!isTrackOrNull(value) || value === null) return false;
  return typeof (value as Record<string, unknown>)['rank'] === 'number';
}

/** Markdown の記号をエスケープする（曲名は外部由来で、ジョブのサマリーでリンクや見出しにさせない）。 */
function escapeMarkdown(value: string): string {
  return forLog(value).replace(/[\\`*_{}[\]()<>#+\-.!|~]/g, '\\$&');
}

/** GitHub Actions のジョブのサマリーに結果を書く（Actions の外では何もしない。失敗しても生成は成功のまま）。 */
function writeStepSummary(
  snapshot: Snapshot,
  previous: Snapshot | null,
  rankingMoods: Map<number, MoodResult | null>,
  rankingFetched: boolean
): void {
  const path = process.env['GITHUB_STEP_SUMMARY'];
  if (!path) return;
  const moodLines = [...rankingMoods].map(([count, mood]) => {
    const before = previous?.ranking_moods?.find((record) => record.count === count);
    const regenerated = mood !== null && mood.generated_at !== before?.mood.generated_at;
    return `- ${rankingMoodLabel(count, rankingMoods)}: ${mood ? (regenerated ? '作り直した' : '前回のまま') : 'なし'}`;
  });
  if (moodLines.length === 0) moodLines.push('- ランキングのムード文: なし');
  const lines = [
    '### Spotify snapshot',
    '',
    `- 状態: ${snapshot.state}`,
    `- 曲: ${snapshot.track ? `${escapeMarkdown(snapshot.track.name)} / ${escapeMarkdown(snapshot.track.artist)}` : 'なし'}`,
    `- ムード文: ${snapshot.mood ? 'あり' : 'なし'}`,
    `- ランキング: ${rankingFetched ? '更新した' : '取得できなかったため前回のまま'}`,
    ...moodLines,
    '',
  ];
  try {
    appendFileSync(path, lines.join('\n'));
  } catch (err) {
    console.warn('[generate] ジョブのサマリーを書けませんでした:', err instanceof Error ? err.message : err);
  }
}

/**
 * 再生中ならそれを、停止中なら「最後に聴いた曲」を決める。
 * 履歴が前回の観測を更新するなら履歴を、そうでなければ前回の観測結果を引き継ぐ。
 */
function resolveSnapshot(
  nowPlaying: NowPlayingResponse,
  recent: RecentlyPlayed | null,
  previous: Snapshot | null
): { snapshot: Snapshot; source: RecentSource | null } {
  if (nowPlaying.is_playing && nowPlaying.track) {
    return {
      source: null,
      snapshot: {
        state: 'playing',
        track: nowPlaying.track,
        mood: nowPlaying.mood,
        observed_at: nowPlaying.fetched_at,
      },
    };
  }

  // 採るべきかどうかは collectRecentlyPlayed が判定済み（採らないなら null）
  if (recent) {
    // observed_at には聴き終えた時刻を入れる。カードの「◯時間前」がこれで正しくなる。
    return {
      source: 'history',
      snapshot: { state: 'recent', track: recent.track, mood: recent.mood, observed_at: recent.played_at },
    };
  }

  if (previous?.track) {
    // observed_at は更新しない。更新すると「たった今」のまま固まってしまう。
    return {
      source: 'carried',
      snapshot: { state: 'recent', track: previous.track, mood: previous.mood, observed_at: previous.observed_at },
    };
  }

  return { source: null, snapshot: { state: 'idle', track: null, mood: null, observed_at: nowPlaying.fetched_at } };
}

/** 前回の文をそのまま残したなら前回の版、今回作ったなら今の版。引き継いだ文は previous.mood と同じオブジェクト。 */
function moodPromptVersion(mood: MoodResult | null, previous: Snapshot | null): Pick<Snapshot, 'mood_prompt_version'> {
  if (!mood) return {};
  const version = mood === previous?.mood ? previous.mood_prompt_version : MOOD_PROMPT_VERSION;
  return version === undefined ? {} : { mood_prompt_version: version };
}

/** iframe ページには、SVGと同じ「最後に聴いた曲」を見せる。 */
function snapshotToResponse(
  snapshot: Snapshot,
  nowPlaying: NowPlayingResponse
): NowPlayingResponse {
  if (snapshot.state === 'playing') return nowPlaying;
  return {
    is_playing: false,
    progress_ms: null,
    track: snapshot.track,
    mood: snapshot.mood,
    fetched_at: nowPlaying.fetched_at,
  };
}

/** last-played.json には、SVGと同じ曲をそのまま出す。 */
function snapshotToLastPlayed(snapshot: Snapshot): LastPlayed {
  if (!snapshot.track) return { track: null, mood: null, played_at: null };
  return { track: snapshot.track, mood: snapshot.mood, played_at: snapshot.observed_at };
}

function readSnapshot(outDir: string): Snapshot | null {
  const path = join(outDir, SNAPSHOT_FILE);
  if (!existsSync(path)) return null;

  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!isSnapshot(parsed)) return null;
    // 自分より新しい版の generate が書いたファイルは、形が分からないので読まない
    if (typeof parsed.schema_version === 'number' && parsed.schema_version > SNAPSHOT_SCHEMA_VERSION) {
      console.warn(
        '[generate] %s は新しい版（schema_version %d）で書かれているため、読まずに作り直します。',
        SNAPSHOT_FILE,
        parsed.schema_version
      );
      return null;
    }
    // 壊れていたら無視して作り直す（1回余分に LLM を呼ぶだけで済む）。
    // 件数ごとに見て、壊れている記録だけを捨てる
    parsed.ranking_moods = Array.isArray(parsed.ranking_moods) ? parsed.ranking_moods.filter(isRankingMoodRecord) : [];
    return upgradeSnapshot(parsed);
  } catch (err) {
    console.warn('[generate] %s を読めませんでした。無視します:', SNAPSHOT_FILE, err);
    return null;
  }
}

/**
 * 古い版が書いた snapshot.json を、今の公開スキーマの形に揃える（ここから last-played.json などに出るため）。
 * v1.8.0 以前のものには track.explicit と mood.model が無い。分からないので explicit は false、model は null にする。
 */
function upgradeSnapshot(snapshot: Snapshot): Snapshot {
  const track = snapshot.track
    ? { ...snapshot.track, explicit: (snapshot.track as Partial<TrackSummary>).explicit === true }
    : null;
  const rankingMoods = (snapshot.ranking_moods ?? []).map((record) => ({
    ...record,
    mood: toMoodResult(record.mood) ?? record.mood,
  }));
  return { ...snapshot, track: track ? orderTrack(track) : null, mood: toMoodResult(snapshot.mood), ranking_moods: rankingMoods };
}

/** 公開スキーマのキーの順番（explicit は duration_ms の後）に並べ直す。 */
function orderTrack(track: TrackSummary): TrackSummary {
  const { id, name, artist, album, album_art_url, duration_ms, explicit, ...rest } = track;
  return { id, name, artist, album, album_art_url, duration_ms, explicit, ...rest };
}

function isSnapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Record<string, unknown>;
  // 日時として読めない observed_at は描画で落ちるうえ、毎回復元されて直らないので捨てる。
  if (typeof snapshot['observed_at'] !== 'string' || Number.isNaN(Date.parse(snapshot['observed_at']))) return false;
  // state・track・mood も、描画が前提にする形でなければ同じく捨てる（復元のたびに描画で落ち続けないように）
  return isSnapshotState(snapshot['state']) && isTrackOrNull(snapshot['track']) && isMoodOrNull(snapshot['mood']);
}

function isSnapshotState(value: unknown): boolean {
  return value === 'playing' || value === 'recent' || value === 'idle';
}

/** null か、描画に使う TrackSummary の必須の項目が文字列で揃っているもの */
function isTrackOrNull(value: unknown): boolean {
  if (value === null) return true;
  if (!value || typeof value !== 'object') return false;
  const track = value as Record<string, unknown>;
  return ['id', 'name', 'artist', 'album', 'spotify_url'].every((key) => typeof track[key] === 'string');
}

function isMoodOrNull(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value !== 'object') return false;
  const mood = value as Record<string, unknown>;
  return typeof mood['text'] === 'string' && typeof mood['generated_at'] === 'string';
}

function isRankingMoodRecord(value: unknown): value is RankingMoodRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<RankingMoodRecord>;
  return (
    typeof record.range === 'string' &&
    typeof record.count === 'number' &&
    Array.isArray(record.track_ids) &&
    record.track_ids.every((id) => typeof id === 'string') &&
    typeof record.mood?.text === 'string' &&
    typeof record.mood.generated_at === 'string'
  );
}

// ログに出す外部由来の文字列は forLog() を通す（src/http/log.ts）。spec が generate から読むので再 export する
export { forLog };

function logState(snapshot: Snapshot, source: RecentSource | null, rankingMoods: Map<number, MoodResult | null>): void {
  if (snapshot.state === 'playing' && snapshot.track) {
    console.log(`  再生中: ${forLog(snapshot.track.name)} / ${forLog(snapshot.track.artist)}`);
    if (snapshot.mood) console.log(`  ムード: ${forLog(snapshot.mood.text)}`);
  } else if (snapshot.state === 'recent' && snapshot.track && source === 'history') {
    console.log(`  停止中。再生履歴から最後に聴いた曲を取得しました: ${forLog(snapshot.track.name)}`);
    if (snapshot.mood) console.log(`  ムード: ${forLog(snapshot.mood.text)}`);
  } else if (snapshot.state === 'recent' && snapshot.track) {
    console.log(`  停止中。前回の観測を引き継ぎます: ${forLog(snapshot.track.name)}`);
  } else {
    console.log('  再生中の曲はなく、引き継げる前回データもありません。');
  }
  for (const [count, mood] of rankingMoods) {
    if (!mood) continue;
    const label = rankingMoods.size > 1 ? `ランキング（上位${count}曲）のムード` : 'ランキングのムード';
    console.log(`  ${label}: ${forLog(mood.text)}（${mood.generated_at} 生成）`);
  }
}

/** どこで時間がかかっているかをログに残す。 */
async function timed<T>(label: string, task: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  const result = await task();
  console.log(`  ${label}: ${Date.now() - startedAt}ms`);
  return result;
}

function write(outputs: Map<string, string>, name: string, content: string): void {
  outputs.set(name, content);
}

/**
 * すべてを一時ファイルに書いてから、まとめて名前を変える。途中で失敗しても（描画の例外・ディスクの空き不足など）
 * 古い SVG と新しい JSON が混ざった出力を残さない。
 *
 * 中身が前回と同じファイルは書き直さない（更新時刻も変えない）。出力を git で管理している人の差分や、
 * 配信側の更新の検知を、実際に変わったファイルだけにする。fetched_at を含む JSON は毎回変わる。
 */
function flushOutputs(outDir: string, outputs: Map<string, string>): void {
  const entries = [...outputs]
    .map(([name, content]) => ({ name, content, target: join(outDir, name), temp: join(outDir, `.${name}.tmp`) }))
    .filter((entry) => {
      if (!isUnchanged(entry.target, entry.content)) return true;
      console.log(`  = ${entry.name}（変更なし）`);
      return false;
    });
  try {
    for (const entry of entries) writeFileSync(entry.temp, entry.content, 'utf8');
    for (const entry of entries) {
      renameSync(entry.temp, entry.target);
      console.log(`  ✓ ${entry.name}`);
    }
  } finally {
    for (const entry of entries) rmSync(entry.temp, { force: true });
  }
}

function isUnchanged(path: string, content: string): boolean {
  try {
    return existsSync(path) && readFileSync(path, 'utf8') === content;
  } catch {
    return false;
  }
}

/**
 * ランキング SVG に焼き込むジャケ写のサイズ。44px で描くので、2倍の画面では 88px が要り、64px 版だとぼやける。
 * SVG は data URI で焼き込むしかなく（camo）、srcset のようにブラウザに選ばせられないので、件数で決める:
 * 300px 版は1枚 15〜30KB 程度（base64 で 20〜40KB）で、RANKING_ART_HIRES_MAX_COUNT 件までなら SVG は 0.5MB に収まる。
 * それより多い件数（最大 50）では 1MB を超えて README の表示が遅くなるので、64px 版（1枚 2〜3KB）にする。
 */
export const RANKING_ART_HIRES_MAX_COUNT = 10;

export function rankingArtSize(count: number): 300 | 64 {
  return count <= RANKING_ART_HIRES_MAX_COUNT ? 300 : 64;
}

/**
 * 件数ごとのランキングのジャケ写（data URI。取れなければ null）。件数によって焼き込むサイズが違う（rankingArtSize）ので、
 * サイズごとに、そのサイズを使う件数の最大まで取り、各件数はその先頭を使う。同じ画像を件数の数だけ取りに行かない。
 * サイズは順に取る（同時に取る数を IMAGE_CONCURRENCY までに保つ）。
 */
async function fetchRankingArts(tracks: TopTrackEntry[], counts: number[]): Promise<Map<number, (string | null)[]>> {
  const needed = new Map<300 | 64, number>();
  for (const count of counts) {
    const size = rankingArtSize(count);
    needed.set(size, Math.max(needed.get(size) ?? 0, count));
  }
  const bySize = new Map<300 | 64, (string | null)[]>();
  for (const [size, count] of needed) {
    bySize.set(
      size,
      await mapWithLimit(tracks.slice(0, count), IMAGE_CONCURRENCY, (track) =>
        track.album_art_url ? fetchImageDataUri(albumArtAtSize(track.album_art_url, size)) : Promise.resolve(null)
      )
    );
  }
  return new Map(counts.map((count) => [count, (bySize.get(rankingArtSize(count)) ?? []).slice(0, count)]));
}

/** ジャケ写の同時取得数。最大51枚を一度に取りに行かない。 */
const IMAGE_CONCURRENCY = 8;

/** 順番を保ったまま、同時に動かす数を limit までに抑える。 */
async function mapWithLimit<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}
