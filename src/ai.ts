import type { Design } from './brand.ts';
import { describe } from './color.ts';
import type { Config } from './config.ts';
import { AppError } from './errors.ts';
import type { Tone } from './templates.ts';

export type Subject = { title: string; summary: string | null; tags: string[] };
export type Plan = { scene: string; headline: string };

const drawStyle = (design: Design, tone: Tone) => [
  'Single centered subject, fully visible with wide margins.',
  `Plain empty ${describe(tone === 'dark' ? design.dark : design.light)} background${tone === 'light' ? ', soft daylight' : ''}.`,
  design.illustration_style ?? 'Clean minimal 3D render, smooth blank surfaces.',
].join(' ');

/** Whether the token may use Workers AI on this account. Costs nothing. */
export async function checkAi(ai: Config['ai']) {
  let response: Response;
  try {
    response = await fetch(`${ai.base}/accounts/${ai.accountId}/ai/models/search?per_page=1`, { headers: { Authorization: `Bearer ${ai.token}` }, signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    console.error('cloudflare unreachable', error);
    throw new AppError(502, 'Cannot reach Cloudflare, try again');
  }
  await response.body?.cancel();
  if (response.ok) return;
  if (response.status === 429 || response.status >= 500) throw new AppError(502, `Cloudflare is having problems (HTTP ${response.status}), try again`);
  throw new AppError(422, `Cloudflare rejected this account ID or token (HTTP ${response.status}). The token needs the Workers AI Read and Edit permissions`);
}

async function run(ai: Config['ai'], model: string, input: unknown): Promise<any> {
  if (!ai.accountId || !ai.token) throw new AppError(503, 'Workers AI is not configured. Add the Cloudflare account ID and token in the dashboard under Settings');
  let response: Response;
  try {
    response = await fetch(`${ai.base}/accounts/${ai.accountId}/ai/run/${model}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ai.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    console.error('workers ai unreachable', error);
    throw new AppError(502, 'Cannot reach Workers AI, try again');
  }
  const body: any = await response.json().catch(() => null);
  if (response.ok && body?.success !== false && body?.result) return body.result;
  const detail = body?.errors?.map((item: { message: string }) => item.message).join('; ') || `HTTP ${response.status}`;
  console.error('workers ai error', model, response.status, detail);
  if (response.status === 429) throw new AppError(429, `Workers AI rejected the request, the daily quota may be used up (resets at 00:00 UTC). Uploaded pictures and text-only templates still work. ${detail}`);
  throw new AppError(502, `Workers AI failed: ${detail}`);
}

/** Turn an article, or a previous version plus a review comment, into a picture description and a headline. */
export async function direct(ai: Config['ai'], subject: Subject, design: Design, tone: Tone, previous?: { scene: string | null; headline: string }, comment?: string): Promise<Plan> {
  const revising = Boolean(previous && comment);
  const result = await run(ai, ai.textModel, {
    max_tokens: 400,
    messages: [
      {
        role: 'system',
        content: `You art-direct blog thumbnails. A card shows a headline and one illustration on a ${tone} background. The brand's main colour is ${describe(design.accent)}; use it for the main object when it suits the subject.
Return JSON with:
- "scene": one or two English sentences for an image model. Describe ONE simple physical object, or two at most, that symbolises the topic, with its colours. Concrete, easy to draw, and specific to this article: prefer an object from its subject (a parcel for software packages, two storage cubes for backups) over a generic padlock or gear. Never mention the background. No people, screens, documents, words, letters, logos or brand names.
- "headline": the headline on the card, in the language of the article.
${revising ? 'You get the previous version and a review comment. Change what the comment asks for and keep everything else exactly as it was, including the headline unless the comment is about the text.' : 'Use the article title unchanged as the headline.'}`,
      },
      { role: 'user', content: JSON.stringify({ title: subject.title, summary: subject.summary, tags: subject.tags, ...(revising ? { previous, comment } : {}) }) },
    ],
    response_format: { type: 'json_schema', json_schema: { type: 'object', properties: { scene: { type: 'string' }, headline: { type: 'string' } }, required: ['scene', 'headline'] } },
  });
  let plan: Partial<Plan> | null = null;
  try { plan = typeof result.response === 'string' ? JSON.parse(result.response) : result.response; } catch { /* reported below */ }
  if (typeof plan?.scene !== 'string' || !plan.scene.trim() || typeof plan.headline !== 'string' || !plan.headline.trim()) {
    throw new AppError(502, 'The text model returned no usable image description, try again');
  }
  return { scene: plan.scene.trim(), headline: revising ? plan.headline.trim() : subject.title };
}

/** A square JPEG. */
export async function draw(ai: Config['ai'], scene: string, design: Design, tone: Tone): Promise<Buffer> {
  const { image } = await run(ai, ai.imageModel, { prompt: `${scene} ${drawStyle(design, tone)}`, steps: 4 });
  if (typeof image !== 'string') throw new AppError(502, 'The image model returned no image, try again');
  return Buffer.from(image, 'base64');
}
