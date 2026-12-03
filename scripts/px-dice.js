// PX 주사위 — 말하는 캐릭터에 따라 Dice So Nice 색을 바꾼다 (Dice So Nice가 켜져 있을 때만 동작)
const SETS = [
  ["dg-olive",    "델타그린 기본 (올리브)", "#f2ecd8", "#4b5320", "#1c1f0d", "#3a4119", "none",     "plastic"],
  ["dg-handler",  "핸들러 (기밀 검정)",     "#c8102e", "#121212", "#000000", "#2a2a2a", "none",     "metal"],
  ["dg-cantu",    "칸투 (담배 연기)",       "#f0c070", "#3d3a36", "#000000", "#5a554e", "cloudy",   "plastic"],
  ["dg-geiger",   "가이거 (기밀 서류)",     "#b3121b", "#efe9da", "#efe9da", "#cfc6ad", "paper",    "plastic"],
  ["dg-herrera",  "에레라 (연료 경고)",     "#111111", "#e8a317", "#e8a317", "#1a1a1a", "speckles", "plastic"],
  ["dg-sims",     "심스 (관제 레이더)",     "#39ff7a", "#06140b", "#000000", "#0f3b1e", "none",     "glass"],
  ["dg-utecht",   "유텍트 (소방)",          "#ffd27a", "#9b1b14", "#3a0705", "#c8a24a", "fire",     "metal"],
  ["dg-young",    "영 (보안군)",            "#ffffff", "#1f2a44", "#0a0f1c", "#8a96b0", "none",     "metal"],
  ["dg-unnatural","초자연 (미고·그레이)",   "#b9f6ff", "#2b1b47", "#000000", "#6be3ff", "stars",    "glass"]
];
const BY_NAME = [["칸투", "dg-cantu"], ["가이거", "dg-geiger"], ["에레라", "dg-herrera"], ["심스", "dg-sims"], ["유텍트", "dg-utecht"], ["영 ", "dg-young"]];

Hooks.once("diceSoNiceReady", dice3d => {
  for (const [name, description, foreground, background, outline, edge, texture, material] of SETS)
    dice3d.addColorset({ name, description, category: "델타그린 PX", foreground, background, outline, edge, texture, material, font: "Arial Black", visibility: "visible" }, "no");
});

function pick(msg, user) {
  const actor = msg?.speakerActor ?? (msg?.speaker?.actor ? game.actors.get(msg.speaker.actor) : null);
  if (actor) {
    if (actor.type === "unnatural") return "dg-unnatural";
    const n = actor.name + " ";
    for (const [k, cs] of BY_NAME) if (n.startsWith(k)) return cs;
    return "dg-olive";
  }
  return user?.isGM ? "dg-handler" : null;
}

Hooks.on("diceSoNiceRollStart", (messageID, context) => {
  try {
    const msg = game.messages.get(messageID);
    const cs = pick(msg, context?.user ?? msg?.author);
    if (!cs) return;
    for (const term of context.roll?.dice ?? []) term.options.colorset = cs;
  } catch (e) { console.warn("deltagreen-ko px-dice", e); }
});
