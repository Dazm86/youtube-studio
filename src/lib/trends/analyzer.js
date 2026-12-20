// AI Analyzer stage: turns each candidate's *measured* signals (already
// computed in scoring.js from real Trends/YouTube/News data) into the two
// judgment-call scores a time series can't answer — shortsFit/longFit —
// plus a clean topic name, a specific angle, and a short reasoning note.
//
// Candidates are sent in small batches (default 5) so one malformed AI
// response only costs a partial re-fallback, not the whole scan — same
// "never let one flaky call break the whole run" philosophy as the rest
// of this app's provider system.

import { generateText } from '../providers/router.js';
import { mapWithConcurrency } from './utils.js';
import { sanitizeTitleAngles } from './titleAngles.js';
// Verified against the real lib/providers/router.js (2026-08-28): the
// actual signature is generateText({ prompt, maxTokens, temperature,
// jsonMode }) returning a plain string (or throwing) — no `system` field
// exists, so the earlier version of this file was silently sending one
// that the router just ignored. Fixed below to use `jsonMode: true`
// instead, and the JSON-only instruction is already part of the prompt
// text in buildAnalyzerPrompt() either way.

const BATCH_SIZE = Number(process.env.TREND_AI_BATCH_SIZE || 5);
// Kept low and separate from the general fetch concurrency — concurrent
// bursts against an AI provider are more likely to trip rate limits than
// concurrent bursts against Trends/YouTube/Reddit/News.
const AI_CONCURRENCY = Number(process.env.TREND_AI_CONCURRENCY || 2);

async function callTextAI(prompt) {
  // NOT using jsonMode here on purpose: this project's jsonMode maps to
  // OpenAI/Groq's response_format: json_object, which requires a JSON
  // *object* at the top level and errors on a bare array — but the
  // analyzer prompt asks for an array (one entry per topic, order-
  // matched). The prompt's own "reply with ONLY a JSON array" instruction
  // plus the regex-extract-then-parse below is the safer combination.
  return await generateText({ prompt, maxTokens: 2400, temperature: 0.4 });
}

function clampScore(n, max) {
  const num = Number(n);
  if (!Number.isFinite(num)) return Math.round(max * 0.5);
  return Math.max(0, Math.min(max, Math.round(num)));
}

function heuristicFormatFit(topic) {
  // Crude no-AI fallback, same spirit as suggest-metadata's
  // heuristic (no-Groq-key) path mentioned in ROADMAP.md.
  const wordCount = (topic || '').trim().split(/\s+/).filter(Boolean).length;
  const shortsFit = wordCount > 0 && wordCount <= 6 ? 8 : 5;
  const longFit = wordCount >= 3 ? 7 : 5;
  return { shortsFit, longFit };
}

function summarizeCandidateForPrompt(c, i) {
  const trendsHint = c.signals?.trendsRelated?.length
    ? `rising/related search interest near seed "${c.seed || 'n/a'}"`
    : 'no direct Trends match (found via news/reddit)';
  const redditHint = c.signals?.reddit?.length
    ? `${c.signals.reddit.length} matching Reddit discussion(s), top score ${Math.max(
        ...c.signals.reddit.map((r) => r.score || 0)
      )}`
    : 'no matching Reddit activity';
  const newsHint = c.signals?.news?.length
    ? `${c.signals.news.length} news article(s) in the last 14 days`
    : 'no recent news coverage';
  const best = (c.youtubeItems || []).filter((v) => v.outlierRatio != null).sort((a, b) => b.outlierRatio - a.outlierRatio)[0];
  const outlierHint = best && best.outlierRatio >= 5
    ? `outlier: a recent video got ${best.views} views on a channel with only ${best.subscribers} subscribers (${Math.round(best.outlierRatio)}x its size) — the topic itself pulls viewers`
    : (c.signals?.outliers?.length ? `found via a small-channel outlier video (${Math.round(c.signals.outliers[0].outlierRatio)}x its channel size)` : null);
  const demandHint = c.signals?.autocomplete?.length ? 'people type this into YouTube search (autocomplete)' : null;
  return [
    `[${i}] topic: "${c.topic}"`,
    `  measured search growth score: ${c.scoreSearchGrowth}/25`,
    `  measured YouTube view-growth score: ${c.scoreViewGrowth}/25`,
    `  measured freshness score: ${c.scoreFreshness}/15 (higher = rose more recently)`,
    `  measured competition score: ${c.scoreCompetition}/15 (higher = LESS existing YouTube supply, i.e. more room for a new channel)`,
    `  context: ${trendsHint}; ${redditHint}; ${newsHint}`,
    ...(outlierHint ? [`  ${outlierHint}`] : []),
    ...(demandHint ? [`  ${demandHint}`] : []),
  ].join('\n');
}

function buildAnalyzerPrompt(batch, topVideos = []) {
  const ownBlock = topVideos.length
    ? `\nThis channel's own best-retaining past videos (prefer angles in a similar spirit, but never repeat them):\n${topVideos
        .slice(0, 5)
        .map((v) => `- ${v.title}`)
        .join('\n')}\n`
    : '';
  return `You are helping "The Mindful Path" — a BRAND NEW mindfulness/
personal-growth YouTube channel with no subscriber base or authority yet,
hosted by an animated presenter named Maya — decide which of the topics
below are worth producing videos about.

For each topic you are given REAL measured signals (not your own guesses):
search-interest growth, YouTube view-growth, freshness (how recently
interest started rising), and competition (higher = LESS existing supply).

IMPORTANT STRATEGY: this channel is new. Do NOT favor a topic just because
it's broadly popular — a huge, saturated topic is a BAD fit right now, no
matter how many people search for it, because a new channel can't compete
for it. Favor topics that are clearly rising (check freshness/growth) but
where competition is still high (meaning: NOT yet crowded). A smaller,
rising, low-competition topic is MORE valuable here than a huge, saturated
one. Let this shape your reasoning and your format-fit scores.

${ownBlock}
Topics:
${batch.map((c, i) => summarizeCandidateForPrompt(c, i)).join('\n\n')}

Reply with ONLY a JSON array, one object per topic, SAME ORDER as above:
[
  {
    "topic": "clean specific topic name",
    "angle": "one-sentence specific take/hook this channel could use",
    "shortsFit": 0-10,
    "longFit": 0-10,
    "suggestedFormat": "short" | "long" | "both",
    "titleAngles": [
      {"style": "question", "title": "a curiosity/question-style video title"},
      {"style": "list", "title": "a numbered/list-style video title"},
      {"style": "story", "title": "a personal-story or myth-busting style video title"}
    ],
    "reasoning": "1-2 sentences, referencing the growth/competition signals"
  }
]`;
}

async function analyzeBatch(batch, topVideos = []) {
  try {
    const raw = await callTextAI(buildAnalyzerPrompt(batch, topVideos));
    const jsonMatch = raw.match(/\[[\s\S]*\]/);
    if (!jsonMatch) throw new Error('AI response did not contain a JSON array');
    const parsed = JSON.parse(jsonMatch[0]);
    return batch.map((c, i) => {
      const ai = parsed[i] || {};
      return {
        ...c,
        finalTopic: ai.topic || c.topic,
        angle: ai.angle || '',
        reasoning: ai.reasoning || '',
        titleAngles: sanitizeTitleAngles(ai.titleAngles),
        scoreShortsFit: clampScore(ai.shortsFit, 10),
        scoreLongFit: clampScore(ai.longFit, 10),
        suggestedFormat: ['short', 'long', 'both'].includes(ai.suggestedFormat)
          ? ai.suggestedFormat
          : 'both',
      };
    });
  } catch (err) {
    console.warn('[trends:analyzer] AI batch failed, using heuristic fallback:', err.message);
    return batch.map((c) => {
      const fit = heuristicFormatFit(c.topic);
      return {
        ...c,
        finalTopic: c.topic,
        angle: '',
        reasoning: 'Heuristic fallback used — AI analyzer was unavailable for this topic.',
        titleAngles: [],
        aiFallback: true,
        scoreShortsFit: fit.shortsFit,
        scoreLongFit: fit.longFit,
        suggestedFormat: 'both',
      };
    });
  }
}

/**
 * Runs the AI analyzer over all scored candidates, batched.
 * @param {Array} candidates - each already carrying scoreSearchGrowth,
 *   scoreViewGrowth, scoreFreshness, scoreCompetition from scoring.js
 */
export async function analyzeTopics(candidates, { emit = () => {}, topVideos = [] } = {}) {
  const batches = [];
  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    batches.push(candidates.slice(i, i + BATCH_SIZE));
  }
  let completed = 0;
  const batchResults = await mapWithConcurrency(batches, AI_CONCURRENCY, async (batch) => {
    const analyzed = await analyzeBatch(batch, topVideos);
    completed += batch.length;
    emit({ stage: 'ai_analyzer', status: 'running', progress: `${completed}/${candidates.length}` });
    return analyzed;
  });
  return batchResults.flat();
}
