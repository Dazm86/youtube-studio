import { startsWithGreeting } from "./greeting.js";
import { getRecentVideoTitles } from "../utils/channelHistory.js";
import { getTopPerformingVideos, getRecentVideoIdsByMode } from "../db/index.js";
import { getAggregateRetentionInsight } from "../repurpose/index.js";
import { generateText } from "../providers/router.js";
import { logEvent } from "../activityLog.js";

// این تابع دقیقاً همون منطقِ api/generate-script/route.js هست، فقط از
// یک route جدا شده تا هم مسیر تعاملی (کاربر تو UI دکمه می‌زنه) و هم
// زمان‌بند خودکار (بدون هیچ درخواست HTTP/کاربری) بتونن صداش بزنن.
export async function generateScript({ topic, mode, accessToken }) {
  const isShort = mode === "short";

  let topicInstruction;
  if (topic && topic.trim()) {
    // ۲۰۲۶-۱۰-۰۱ — «ایده‌هایِ من» ممکنه به فارسی نوشته شده باشه؛ مدل باید
    // معنیش رو بفهمه ولی کلِ اسکریپت انگلیسی بمونه (چکِ زبانِ پایین‌تر هم
    // همین رو verify می‌کنه).
    const nonEnglishNote = /[^\x00-\x7F]/.test(topic)
      ? " (The topic may be written in another language, e.g. Persian — understand its meaning, but write the ENTIRE script in English.)"
      : "";
    topicInstruction = `The topic/theme for this video is: \"${topic.trim()}\"${nonEnglishNote}`;
  } else {
    const recentTitles = await getRecentVideoTitles(accessToken, 15);
    const avoidList =
      recentTitles.length > 0
        ? `\n\nVideos already published on this channel (do NOT repeat these topics or angles, pick something genuinely different):\n${recentTitles
            .map((t) => `- ${t}`)
            .join("\n")}`
        : "";
    topicInstruction = `Pick a fresh, specific mindfulness or motivational theme yourself (avoid generic or overused topics like just "gratitude" or "believe in yourself" on their own — find a specific angle or story-like framing).${avoidList}`;
  }

  const structureInstruction = isShort
    ? `Write a spoken narration script for a short video — target 70-110 words when read aloud (aim for 35-45 seconds, not the full 60-second ceiling: near-100% watch-through and replays are stronger virality signals for Shorts than extra runtime, so trim ruthlessly — cut metaphorical flourish, cut restating the same point twice — rather than let any beat run long). Structured in four beats:
1. Hook (first ~3 seconds, max 10-12 words — must be sayable out loud in under 3 seconds): NEVER open with a greeting or introduction — no "Hi", "Hey", "Hello", "Welcome", "I'm Maya", "Today we're..." — the very first word must already be part of the hook itself (every second spent saying hello is a second the viewer can swipe away). BLUNT and DIRECT, never a soft metaphor or a gentle "have you ever felt like..." framing — those read as slow and vague on Shorts specifically. Prefer a direct imperative command ("Stop doing X. Do this instead.") or a blunt, concrete claim about the exact situation, over a poetic image. A mistake/warning about something the viewer is likely doing right now, or a direct question, both still work — as long as it's stated plainly, not dressed up in metaphor.
2. Quick relatable beat (next ~5 seconds MAX, roughly 10-15 words — this is intentionally short): just enough to confirm "yes, this is you" — do not re-describe or linger on the problem. The absolute latest point the actual trick/method/answer should start being named is around the 8-second mark total (hook + this beat combined) — describing the problem for much longer than that is the single most common way a Shorts script loses viewers before it ever pays off.
3. Insight (remaining middle, the bulk of the runtime): the core reframe, trick, or unexpected angle, stated as a concrete, nameable thing — not just a slogan.
4. Closing (final ~10-15 seconds): end with one specific, personal question tied directly to this video's topic, then explicitly invite viewers to answer in the comments (in the spirit of: "What's a memory you can't seem to shake? Tell me in the comments." — always reworded and specific to this video's actual topic, never a generic "what do you think?" — the easier it is to answer in just a few words, the better, since friction kills comments). Woven into that same closing breath (not a separate beat), add one quick, natural nudge toward subscribing — never the bare phrase "like and subscribe"; instead make the viewer feel they'd be missing something specific if they scrolled past, not that they'd be doing Maya a favor (e.g. hinting this is one piece of something ongoing). One clause is enough — it should feel like part of the goodbye, not an ad break. Additionally, land the very last few WORDS (not a whole restated sentence — half a beat, at most about one second of speech) on something that echoes the opening hook, so it loops back almost subliminally. Keep this genuinely subtle: if a viewer consciously notices "oh, this is looping me back to the start", it ran too long and too on-the-nose — it should work on a rewatch without announcing itself on a first watch.`
    : `Write a spoken narration script for a long-form video that MUST run past the 8-minute mark when read aloud — target 1200-1500 words, never fewer than 1200. Structure it around 3-4 deep sub-sections that each get real room to breathe (a few hundred words each, packed with concrete detail — this is a deep dive, not a quick overview):
1. Hook + Root Cause: open with a question or short story that pulls the viewer in, then dig into WHY this problem actually happens — the real, underlying cause most people never examine. Within the first 30-45 seconds — before going deep into that root-cause explanation — briefly and explicitly preview what the viewer will walk away with by the end (one sentence, e.g. "By the end of this, you'll know exactly why this happens and the one thing that actually helps"), so they know what they're getting before the deep dive starts, even though the full answer comes later.
2. Symptoms / How It Shows Up: describe, specifically and relatably, how this plays out in someone's actual daily life — enough detail that the viewer recognizes themselves in it.
3. Real Story: one real-feeling story, experience, or scenario — a specific character or moment, not an abstraction — that makes it concrete. Keep this genuinely brief: **no more than ~100 words (about 40 seconds of speaking time)** — a vivid, specific detail or two, not a leisurely narrated scene with its own beginning/middle/end. This is a seasoning beat, not a section — if it runs long, it eats directly into the time a viewer expected to spend on the actual solution, which is the single most common reason a long-form video's retention collapses partway through.
4. Actionable Steps: by roughly 280-320 words into the script — about the 2-minute mark when read aloud, not later — the first concrete, actionable step must have already started. A viewer clicked for the steps; every extra sentence spent before step one begins past that point directly costs retention. 3-5 concrete, specific steps the viewer can actually take, each explained enough to be genuinely useful, not just listed in passing. Right after the single most useful step lands — the one moment in the video where a viewer would most feel "yes, that's exactly my problem" — add ONE quick, natural line inviting a like, framed as agreement/relating rather than a favor (in the spirit of, always reworded fresh, never verbatim): "If that's hit home for you, hit like — it helps me know these are actually landing." This must feel like a spontaneous aside in Maya's voice, not a scripted ad-break, and it is separate from the subscribe moment below (never combine into one bare "like and subscribe" line).
Close with a brief, inspiring wrap-up that invites reflection, then end with one specific, personal question tied directly to this video's topic, explicitly inviting viewers to share their answer in the comments (in the spirit of: "What's a memory you can't seem to shake? Let me know in the comments." — always reworded and specific to this video's actual topic, never a generic "what do you think?" — the easier it is to answer in a few words, the better). Somewhere in that same closing, weave in ONE reason to subscribe that makes the viewer feel it's for THEM, not a favor to the channel — pick whichever fits this video best, reworded fresh every time, never the bare phrase "like and subscribe":
  (a) tease something specific and concrete coming in a future video that this one sets up, so subscribing means not missing the next piece;
  (b) name the kind of person who needs this channel ("if you're someone who's tired of X, this is where you belong") so subscribing feels like joining something, not doing a favor;
  (c) speak to an ongoing relationship ("I'll be here every week working through this with you") rather than a one-time transaction.
Choose ONE, keep it to a sentence or two, and it must feel like a continuation of her voice, not a tonal shift into ad-read mode.
Vary sentence rhythm so it doesn't feel repetitive over the longer length. Do not rush any section to hit a shorter length — if a section feels thin, expand it with more concrete detail, examples, or explanation rather than moving on early.`;

  // حلقه‌ی بازخورد: بهترین ویدیوهای قبلی از نظر نگه‌داشت مخاطب (اگه داده‌ای
  // باشه) — فقط جمله‌ی اول هرکدوم رو می‌فرستیم، نه کل اسکریپت، تا هزینه‌ی
  // پرامپت زیاد نشه.
  let feedbackContext = "";
  try {
    const topVideos = await getTopPerformingVideos(5);
    if (topVideos.length > 0) {
      const examples = topVideos
        .map((v) => {
          const opener = (v.script || "").trim().split(/(?<=[.!?])\s+/).slice(0, 1).join(" ");
          return `- "${v.title}" (${Math.round(v.retention_pct)}% average retention) opened with: "${opener}"`;
        })
        .join("\n");
      feedbackContext = `\n\nThis channel's best-performing past videos by audience retention — notice what kind of opening/angle earns attention, and let that instinct guide you (never copy these lines):\n${examples}\n`;
    }
  } catch (err) {
    console.error("feedback loop lookup failed (continuing without it):", err.message);
  }

  // ۲۰۲۶-۰۸-۳۰ — فیدبک‌لوپِ دوم، مکملِ بالایی: بالایی می‌گه «کدوم ویدیوها
  // خوب بودن»، این یکی می‌گه «معمولاً *کجایِ* طولِ ویدیو مخاطب رو
  // از دست می‌دیم» — بر اساسِ میانگینِ واقعیِ منحنیِ نگه‌داشتِ چند
  // ویدیویِ اخیرِ همین mode، نه حدس.
  let retentionPacingInstruction = "";
  try {
    const recentIds = await getRecentVideoIdsByMode(mode, 5);
    const insight = await getAggregateRetentionInsight(accessToken, recentIds);
    if (insight) {
      retentionPacingInstruction = `\n\nIMPORTANT pacing note based on real retention data from this channel's last ${insight.videosAnalyzed} ${isShort ? "shorts" : "long-form videos"}: audience retention consistently drops most around the ${insight.worstBucketStartPct}%-${insight.worstBucketEndPct}% mark of the video's runtime. When you get to roughly that point in THIS script, make a deliberate effort to re-hook attention there — a new question, a sharp turn, a surprising detail, or a pacing shift — rather than letting that section coast.`;
    }
  } catch (err) {
    console.error("retention pacing lookup failed (continuing without it):", err.message);
  }

  const prompt = `You are the scriptwriter for Maya, the host of a YouTube channel called "The Mindful Path". This is insight and personal-growth content, not pure entertainment — viewers come for a feeling, an idea, or a shift in perspective, so every script should follow the arc: STORY -> EMOTION -> INSIGHT -> ACTION.

Maya's personality: energetic and inspiring. She talks like she genuinely can't wait to tell you this — real excitement, not forced hype. Short, punchy sentences — when a point really needs to land, break it down into quick 3-5 word bursts instead of one long flowing sentence, so the pacing itself feels alive. She reacts to her own points as she says them (a little surprise, a laugh in the phrasing) instead of stating things flatly. She speaks directly to "you", and calls the viewer "friend" sometimes, naturally, never stiffly.

Give her a few recurring verbal habits so she feels like a consistent host, not a generic narrator — but reword them fresh each time so nothing ever feels copy-pasted between videos:
- Swinging into the big idea, in the spirit of (don't reuse verbatim): "Okay, here's the part that changes everything." / "But here's the thing nobody tells you." / "Ready? Because this one's good."
- A short reactive aside here and there, in the spirit of: "I know, right?" / "Stay with me." / "Yes — really."
- A brief personal self-disclosure right in the short-form relatable beat (or the "Symptoms / How It Shows Up" section of a long-form script), in the spirit of (don't reuse verbatim): "I've been exactly there." / "I used to feel this every single night." / "This one's personal for me too." — makes it feel lived, not observed from the outside. On Shorts specifically, that beat is only ~10-15 words total, so keep this to a handful of words, not a full extra sentence.
- A punchy, energizing sign-off, in the spirit of: "Go be unstoppable, friend." — always reworded, never the same line twice.
Use at most two of these habits in one script — enough to feel like her, not so many it feels gimmicky.
${feedbackContext}
${retentionPacingInstruction}
${topicInstruction}

${structureInstruction}

Requirements:
- Plain spoken English text only. No titles, no headers, no stage directions, no markdown, no emojis, no beat labels like "Hook:" or "Insight:" — just the flowing narration itself.
- Written in first person as Maya.
- The very first sentence must be a strong hook: a surprising statement, a relatable "you've probably felt this" moment, or a direct question — something that makes someone stop scrolling in the first 3 seconds. Do not start with a slow or generic opener like "I want to share something with you."
- Whatever the hook promises, the Insight section must concretely deliver it. If the hook implies an answer, a method, or a fix, state that specific thing plainly somewhere in the middle — not just related musing around it. A viewer should be able to say, in one plain sentence, exactly what they learned or walked away with; if they can't, the script hasn't actually delivered on its own opening.
- Match the emotional weight of the delivery to the actual size of the idea. A small, simple, practical insight should sound warm and clear, not epic or heavy — save the bigger emotional swings (the "this changes everything" register) for ideas that genuinely earn it. Overplaying a small point reads as forced, not inspiring.
- Use punctuation to shape how it sounds spoken aloud, not just how it reads: a comma or em dash for a short breath, an ellipsis or period-then-pause for a longer beat before a key line lands. This is the only reliable way to shape TTS pacing here (SSML pause tags are not supported reliably), so lean on natural sentence rhythm rather than long unbroken run-on sentences.
- Prefer simple, common, everyday words over rare or idiomatic ones wherever a plainer word carries the same meaning just as well (e.g. "control" over "reins", "grip" over "helm") — this isn't about dumbing anything down, it's that the free TTS engine here occasionally mispronounces or glitches on less common words, and an audibly wrong or robotic-sounding word breaks a listener's attention far more than a slightly plainer word choice would have.
- Keep every sentence under about 22 words (most far shorter). Sentences are shown on screen as on-screen captions that must fit in two lines, and the local TTS engine reads one sentence at a time and cuts off very long ones — split a long thought into two sentences instead of chaining clauses with commas.
- Introduce something new roughly every 20-30 seconds of spoken time — a new question, a real example, an impactful line, or a clear beat change — so the script never idles on one point too long.
- Never use standalone generic motivational clichés ("just believe in yourself", "never give up", "you can do anything") without a story, reason, or concrete example behind them.
- Do not repeat the same idea twice.
- When explaining an internal/emotional state (not in every script, just where it genuinely fits), reach for one concrete nature or sensory image instead of an abstract label — a storm instead of "overwhelmed", roots holding through wind instead of "resilience", a river finding its way around a rock instead of "adapting". Use this occasionally, as a seasoning, never forced into a script where it doesn't naturally fit.

Respond with ONLY the narration text itself, nothing else.`;

  let script = await generateText({
    prompt,
    temperature: 1,
    // قبلاً ۴۰۰ بود — با مدلِ reasoning جدید (gpt-oss-120b، از ۲۰۲۶-۰۸-۱۸)
    // حتی با reasoning_effort="low" یه مقدار توکن صرفِ فکرکردنِ پنهان
    // می‌شه؛ ۷۰۰ برای یک اسکریپتِ حالا ۷۰-۱۱۰ کلمه‌ای (~۱۰۰-۱۵۰ توکن،
    // هدفِ تنگ‌ترشده‌ی ۲۰۲۶-۰۹-۰۸) حاشیه‌ی امنِ حتی بیشتری می‌ذاره تا
    // content خالی برنگرده.
    maxTokens: isShort ? 700 : 3000,
  });

  // شبکه‌ی ایمنیِ کیفیت: طول + تنوعِ شروعِ جمله + وجودِ حداقل یک مثال/عددِ
  // مشخص (نه صرفاً کلیاتِ انگیزشی). پرامپتِ بالا صراحتاً هرسه‌تا رو
  // می‌خواد، ولی مدل‌ها گاهی ازش کوتاه میان — این‌جا فقط تشخیص می‌دیم، نه
  // اصلاحِ دستی؛ اگه هرکدوم افتاد، یک تلاشِ دومِ صریح‌تر (با تأکید روی
  // همونی که افتاده) امتحان می‌کنیم و با همون نتیجه (حتی اگه بازم افتاد)
  // ادامه می‌دیم — کل پایپ‌لاین رو به‌خاطرِ یک شرطِ نرم متوقف نمی‌کنیم.
  const wordCount = () => script.trim().split(/\s+/).filter(Boolean).length;

  // جمله‌ها رو با یک split سبک (نه یک پارسرِ کامل) جدا می‌کنیم؛ برای
  // تشخیصِ الگو کافیه، نیازی به دقتِ زبان‌شناسیِ کامل نیست.
  function startsWithIOrYouShare(text) {
    const sentences = text.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
    if (sentences.length < 4) return 0; // اسکریپتِ خیلی کوتاه، این چک بی‌معنیه
    const iOrYouCount = sentences.filter((s) => /^(I|You)\b/i.test(s)).length;
    return iOrYouCount / sentences.length;
  }
  function hasConcreteExample(text) {
    // یا یه عددِ مشخص (حداقل یکی/دو رقم یا یه عددِ نوشته‌شده با کلمه) یا
    // عبارت‌های رایجِ معرفیِ مثال/داستانِ واقعی.
    return (
      /\b\d{1,3}(,\d{3})*(\.\d+)?\b/.test(text) ||
      /\b(one|two|three|four|five|six|seven|first|second|third)\b/i.test(text) ||
      /\b(for example|for instance|like the time|I remember when|one day|last (week|month|year))\b/i.test(text)
    );
  }
  // ۲۰۲۶-۰۹-۱۰ — چکِ محلی/بدونِ AI، سریع و رایگان. دلیلِ وجودش: یک ویدیوی
  // کاملاً انگلیسی (عنوان/دیسکریپشن/هویتِ کانال) یک بار با یک اسکریپتِ
  // کاملاً آلمانی رندر و آپلود شد — هیچ‌جای کد صراحتاً زبانِ دیگه‌ای رو
  // انتخاب نکرده بود (فقط caption ها به آلمانی ترجمه می‌شن، نه صدایِ
  // اصلی)، پس محتمل‌ترین توضیح یک لغزشِ نادرِ خودِ مدلِ زبانی موقعِ تولیدِ
  // اسکریپته (temperature=1، و مدل‌های زبانی گاهی، به‌ندرت، زبانِ خروجی
  // رو عوض می‌کنن) — و تا وقتی کسی دستی ویدیو رو نگاه نکرد کشف نشد. یک
  // چکِ زبان‌شناسیِ کامل لازم نیست: تو یک متنِ واقعاً انگلیسی، نسبتِ
  // کلماتِ فوق‌رایجِ انگلیسی («the»، «you»، «is»، «to»، ...) همیشه بالاست؛
  // تو هر زبانِ دیگه‌ای تقریباً صفره.
  function looksLikeEnglish(text) {
    const words = text.toLowerCase().match(/[a-z']+/g) || [];
    if (words.length < 20) return true; // متنِ خیلی کوتاه، این چک بی‌معنیه
    const commonEnglish = new Set([
      "the", "a", "an", "and", "to", "of", "in", "is", "it", "you", "that",
      "this", "for", "on", "with", "as", "are", "be", "your", "i", "not",
      "but", "or", "was", "if", "at", "so", "what", "how", "have", "do",
    ]);
    const hits = words.filter((w) => commonEnglish.has(w)).length;
    return hits / words.length > 0.12; // انگلیسیِ طبیعی معمولاً خیلی بالاتر از اینه؛ حاشیه‌ی امنِ زیادی داره
  }

  const issues = [];
  const isEnglish = looksLikeEnglish(script);
  if (!isEnglish) issues.push("متن به انگلیسی نیست (یا نسبتِ کلماتِ انگلیسیش غیرِعادی پایینه) — باید کاملاً به زبانِ انگلیسی بازنویسی بشه");
  if (!isShort) {
    const starterShare = startsWithIOrYouShare(script);
    const hasExample = hasConcreteExample(script);
    const tooShort = wordCount() < 1150;
    if (tooShort) issues.push(`طول کافی نیست (فقط ~${wordCount()} کلمه، حداقل ۱۲۰۰+ لازمه)`);
    if (starterShare > 0.6)
      issues.push(`بیش‌ازحد جمله‌ها با "I"/"You" شروع می‌شن (${Math.round(starterShare * 100)}٪) — تنوعِ ساختارِ جمله کمه`);
    if (!hasExample) issues.push("هیچ عدد/مثال/رویدادِ مشخصی نداره — بیش‌ازحد کلی و انتزاعیه");
  } else {
    // ۲۰۲۶-۰۸-۲۹ — این چک قبلاً فقط برایِ لانگ بود؛ شورت هیچ self-check
    // ای نداشت. دقیقاً یک ویدیویِ شورت بود که وسطِ جمله قطع شد (بازخوردِ
    // Gemini، همون روز فیکس شد در سطحِ اندازه‌گیریِ صدا) — طولِ نامناسبِ
    // اسکریپت هم می‌تونه به همون کلاس مشکل دامن بزنه، پس این‌جا هم آستانه‌ی
    // مناسبِ خودش رو گرفت.
    if (startsWithGreeting(script)) {
      issues.push("شورت با سلام/معرفی شروع شده (Hi/Hey/Welcome/I'm Maya/Today we're...) — اولین کلمه باید مستقیم خودِ هوک باشه، بدونِ هیچ سلام یا معرفی");
    }
    const wc = wordCount();
    if (wc < 70) issues.push(`اسکریپتِ شورت خیلی کوتاهه (فقط ~${wc} کلمه، هدف ۷۰-۱۱۰ کلمه‌ست)`);
    if (wc > 150) issues.push(`اسکریپتِ شورت احتمالاً خیلی بلنده (~${wc} کلمه) — هدف ۷۰-۱۱۰ کلمه‌ست (۳۵-۴۵ ثانیه)، نه سقفِ ۶۰ ثانیه`);
  }

  // ۲۰۲۶-۰۸-۲۹ — چکِ کیفیِ جدید، AI-محور، هم برای شورت هم لانگ: چک‌های
  // بالا فقط ساختاری‌ان (طول، تنوعِ جمله)؛ این یکی مستقیماً همون قانون‌های
  // پرامپتِ بالا رو verify می‌کنه — آیا هوکِ ابتدایی واقعاً تو متن ادا
  // می‌شه؟ آیا وزنِ لحن با اندازه‌ی خودِ ایده هم‌خونیه؟ (دقیقاً همون دو
  // نکته‌ای که همین امروز، زودتر، طبقِ بازخوردِ Gemini به پرامپت اضافه
  // شد — این‌جا صرفاً «امیدوار بودن که مدل پرامپتِ خودش رو ۱۰۰٪ دنبال
  // کنه» رو با یک بازبینیِ واقعی جایگزین می‌کنه، الگویِ classic
  // «تولیدکننده + بازبین».) هزینه: یک فراخوانیِ AI اضافه به ازایِ هر
  // اسکریپت — قابلِ توجهه ولی سبک (maxTokens کم، jsonMode).
  try {
    const pacingCriterion = !isShort
      ? `\n3. pacingOk: does the "Real Story" section stay genuinely brief (roughly 100 words or less — a quick vivid detail, not a fully narrated scene), and do the actionable steps clearly begin within the first quarter or so of the script rather than being delayed by extended scene-setting or storytelling? Mark false if the story runs long or the steps start late — this is the single most common way a long-form script loses viewers partway through.`
      : "";
    const reviewRaw = await generateText({
      prompt: `Review this ${isShort ? "60-second Shorts" : "long-form"} spoken-narration script against ${
        isShort ? "two" : "three"
      } specific criteria:

1. hookDelivered: the script opens with a hook (a promise, a question, or a surprising claim). Does the rest of the script actually deliver on whatever that opening implies — a concrete answer, method, or payoff the listener can name in one sentence? Or does it just circle around related musing without ever landing on the thing it opened with?
2. toneAppropriate: does the emotional weight/drama of the writing match how big the actual idea is? A small, simple, practical insight written with epic/heavy language should be marked false.${pacingCriterion}

Script:
"""
${script}
"""

Reply with ONLY a JSON object, no other text:
{"hookDelivered": true or false, "toneAppropriate": true or false${
        !isShort ? ', "pacingOk": true or false' : ""
      }, "issues": ["short specific note in Persian for each problem found, empty array if none"]}`,
      jsonMode: true,
      maxTokens: 350,
      temperature: 0.3,
    });
    const parsed = JSON.parse(reviewRaw.replace(/```json|```/g, "").trim());
    if (parsed.hookDelivered === false) issues.push("هوکِ ابتدایی وعده‌ای می‌ده که وسطِ متن واقعاً ادا نمی‌شه");
    if (parsed.toneAppropriate === false) issues.push("وزنِ لحن با اندازه‌ی واقعیِ ایده هم‌خونی نداره (خیلی دراماتیک/سنگین)");
    if (!isShort && parsed.pacingOk === false)
      issues.push("بخشِ داستان خیلی طولانی شده یا گام‌هایِ عملی خیلی دیر شروع می‌شن — باید داستان کوتاه بمونه و راهکار زود شروع بشه");
    for (const extra of parsed.issues || []) {
      if (extra && typeof extra === "string") issues.push(extra);
    }
  } catch (err) {
    // بازبینیِ AI صرفاً یک لایه‌ی اضافه‌ست — شکستش (پاسخِ غیرِ JSON،
    // provider در دسترس نبود، و غیره) نباید کلِ ساختِ اسکریپت رو متوقف
    // کنه، فقط این یک چک نادیده گرفته می‌شه.
    console.warn("generateScript: بازبینیِ AIِ اسکریپت شکست خورد (نادیده گرفته می‌شه):", err.message);
  }

  if (issues.length > 0) {
    console.warn(`generateScript: اولین پیش‌نویس مشکل داشت (${issues.join("؛ ")}) — یک تلاشِ دومِ صریح‌تر`);
    const lengthReminder = isShort
      ? "Target length is 70-110 words when read aloud (aim for 35-45 seconds — NOT the full 60-second ceiling, and NOT the old 90-130 word range)."
      : "The absolute length requirement is 1200+ words.";
    script = await generateText({
      prompt: `${prompt}\n\nIMPORTANT — your previous draft had these specific problems, fix ALL of them in this rewrite:\n${issues
        .map((s) => `- ${s}`)
        .join("\n")}\n${lengthReminder} Vary how sentences start — not every sentence should begin with "I" or "You". Whatever the hook promises, make sure the middle of the script concretely delivers it, and match the emotional tone to the actual size of the idea.`,
      temperature: 1,
      maxTokens: isShort ? 700 : 3000,
    });
    if (!isShort && wordCount() < 1150) {
      console.warn(`generateScript: تلاشِ دوم هم کوتاه موند (~${wordCount()} کلمه) — با همین ادامه می‌دیم`);
    }
    if (!isEnglish && !looksLikeEnglish(script)) {
      // برخلافِ بقیه‌ی چک‌های نرم، این یکی رو با صدایِ بلندتر لاگ می‌کنیم:
      // یه اسکریپتِ کاملاً به زبانِ اشتباه یعنی کلِ ویدیو غیرِقابل‌استفاده‌ست
      // (نه فقط یه ایرادِ کیفیِ جزئی)، و همون بارِ اول دقیقاً همین اتفاق
      // افتاد و کسی متوجه نشد تا وقتی که ویدیو آپلود شده بود. پایپ‌لاین
      // رو متوقف نمی‌کنیم (ممکنه یه false positive باشه)، ولی این باید
      // واضح تو /activity دیده بشه.
      console.error("generateScript: تلاشِ دوم هم به‌نظر انگلیسی نیست — لطفاً این ویدیو رو قبل از انتشار دستی چک کن");
      logEvent({
        type: "script_wrong_language_suspected",
        message: `اسکریپتِ ${isShort ? "شورت" : "لانگ"} حتی بعدِ تلاشِ دوم هم به‌نظر انگلیسی نیست — قبل از انتشار حتماً دستی چک کن`,
        metadata: { mode },
      });
    }
    // بعد از تلاشِ دوم دوباره بازبینیِ AI رو صدا نمی‌زنیم (هزینه/تاخیرِ
    // اضافه) — فقط تو گزارشِ فعالیت مشخص می‌کنیم که تلاشِ اول این
    // مشکلات رو داشت و یک اصلاح انجام شد، نه اینکه مشکلات لزوماً کاملاً
    // برطرف شدن.
    logEvent({
      type: "script_review_flagged",
      message: `اسکریپتِ ${isShort ? "شورت" : "لانگ"} تو تلاشِ اول این مشکلات رو داشت (یک تلاشِ دومِ اصلاح‌شده انجام شد): ${issues.join("؛ ")}`,
      metadata: { mode, issues },
    });
  }

  return { script };
}
