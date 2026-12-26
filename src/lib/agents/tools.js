import { TOOLS, TOOL_EXECUTORS } from "../assistant/tools.js";
import { listIdeas, addProposedIdea } from "../ideas/db.js";
import { EXTRA_TOOLS, EXTRA_EXECUTORS } from "./external.js";

const IDEA_TOOLS = [
  {
    type: "function",
    function: { name: "list_ideas", description: "ایده‌هایِ منتظر تو صف", parameters: { type: "object", properties: {} } },
  },
  {
    type: "function",
    function: {
      name: "propose_idea",
      description: "ایده رو به صفِ «منتظر تأیید» می‌فرسته",
      parameters: {
        type: "object",
        properties: {
          idea: { type: "string" },
          notes: { type: "string" },
          format: { type: "string", enum: ["both", "long", "short"] },
        },
        required: ["idea"],
      },
    },
  },
];

export const ALL_TOOLS = [...TOOLS, ...IDEA_TOOLS, ...EXTRA_TOOLS];

export const ALL_EXECUTORS = {
  ...TOOL_EXECUTORS,
  ...EXTRA_EXECUTORS,
  list_ideas: async () => (await listIdeas({ status: "pending" })).slice(0, 30).map((i) => ({ idea: i.idea, format: i.format })),
  propose_idea: async ({ idea, notes, format } = {}, { proposals }) => {
    const text = String(idea || "").trim().slice(0, 300);
    if (text.length < 3) return { error: "ایده خیلی کوتاهه" };
    if (proposals.length >= 5) return { error: "حداکثر ۵ پیشنهاد در هر جواب" };
    const row = await addProposedIdea({
      idea: text,
      notes: String(notes || "").slice(0, 600),
      format: ["long", "short"].includes(format) ? format : "both",
    });
    if (!row) return { status: "این ایده از قبل ثبت شده" };
    proposals.push({ idea: row.idea });
    return { status: "به صفِ تأیید رفت" };
  },
};
