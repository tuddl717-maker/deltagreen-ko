/**
 * 가스등 무대 (gaslight-stage)
 * 시스템과 상관없이 쓰는 비주얼노벨식 무대.
 * - 장면마다 PC(왼쪽)·NPC(오른쪽) 초상화를 띄운다. 데이터는 장면 플래그에 저장되어 모두에게 같이 보인다.
 * - 채팅으로 그 인물이 말하면 초상화 옆에 말풍선이 뜨고 초상화가 밝아진다.
 * - GM은 액터 탭에서 액터를 캔버스로 끌어다 놓으면 토큰 대신 무대에 올린다(Shift를 누른 채 놓으면 원래대로 토큰).
 */

const MOD = "gaslight-stage";
const PC_MAX = 6;
const NPC_MAX = 4;

/* ---------------- 설정 ---------------- */

Hooks.once("init", () => {
  const reg = (key, data) => game.settings.register(MOD, key, data);

  reg("defaultOn", {
    name: "새 장면에서 무대 켜기",
    hint: "무대를 한 번도 설정하지 않은 장면에서 무대를 켠 상태로 시작합니다.",
    scope: "world", config: true, type: Boolean, default: true,
    onChange: () => Stage.render()
  });
  reg("pcSlots", {
    scope: "world", config: false, type: Array, default: []
  });
  reg("dropToStage", {
    name: "액터를 끌어다 놓으면 무대에 올리기",
    hint: "켜 두면 GM이 액터를 캔버스에 놓을 때 토큰 대신 무대에 올립니다. Shift를 누른 채 놓으면 토큰이 됩니다.",
    scope: "world", config: true, type: Boolean, default: true
  });
  reg("autoNpc", {
    name: "GM이 말하면 NPC 자동 등장",
    hint: "GM이 무대에 없는 인물로 말하면 그 인물을 NPC 칸에 자동으로 올립니다.",
    scope: "world", config: true, type: Boolean, default: false
  });
  reg("bubbles", {
    name: "말풍선 보이기",
    scope: "client", config: true, type: Boolean, default: true
  });
  reg("bubbleSeconds", {
    name: "말풍선 기본 시간(초)",
    hint: "글자 수에 따라 조금씩 늘어납니다(최대 20초).",
    scope: "client", config: true, type: Number, default: 5,
    range: { min: 2, max: 15, step: 1 }
  });
  reg("cardHeight", {
    name: "초상화 크기(화면 높이 %)",
    hint: "인물이 많으면 화면에 맞게 자동으로 줄어듭니다.",
    scope: "client", config: true, type: Number, default: 24,
    range: { min: 10, max: 45, step: 1 },
    onChange: () => Stage.layout()
  });
  reg("dimOthers", {
    name: "말하는 사람 외에는 살짝 어둡게",
    scope: "client", config: true, type: Boolean, default: true
  });
  reg("showStage", {
    name: "내 화면에 무대 보이기",
    scope: "client", config: true, type: Boolean, default: true,
    onChange: () => Stage.render()
  });
});

/* ---------------- 도우미 ---------------- */

function resolveActor(ref) {
  if (!ref) return null;
  if (ref instanceof Actor) return ref;
  if (typeof ref === "string") {
    if (ref.includes(".")) {
      try { const doc = fromUuidSync(ref); return doc instanceof Actor ? doc : doc?.actor ?? null; } catch { return null; }
    }
    return game.actors.get(ref) ?? game.actors.getName(ref) ?? null;
  }
  return ref.actor ?? null;
}

function baseId(actor) {
  return actor?.id ?? null;
}

function emptyData() {
  return { enabled: game.settings.get(MOD, "defaultOn"), pcs: null, npcs: [], focus: null };
}

function getData(scene = canvas?.scene) {
  const f = scene?.getFlag(MOD, "stage");
  const d = emptyData();
  if (!f) return d;
  return {
    enabled: f.enabled ?? d.enabled,
    pcs: Array.isArray(f.pcs) ? f.pcs : null,
    npcs: Array.isArray(f.npcs) ? f.npcs : [],
    focus: f.focus ?? null
  };
}

/** 장면에 PC 목록이 없으면 월드 기본값, 그것도 없으면 플레이어에게 배정된 캐릭터. */
function effectivePcs(data) {
  if (data.pcs) return data.pcs;
  const saved = game.settings.get(MOD, "pcSlots");
  if (saved?.length) return saved;
  return game.users
    .filter(u => !u.isGM && u.character)
    .map(u => ({ uuid: u.character.uuid, visible: true }));
}

async function saveData(patch, scene = canvas?.scene) {
  if (!scene || !game.user.isGM) return;
  const cur = getData(scene);
  const next = { ...cur, ...patch };
  await scene.setFlag(MOD, "stage", next);
}

function escapeHtml(s) {
  const d = document.createElement("div");
  d.textContent = String(s ?? "");
  return d.innerHTML;
}

function messageToSpeech(message, limit = 180) {
  const raw = String(message?.content ?? "");
  if (!raw) return "";
  const div = document.createElement("div");
  div.innerHTML = raw;
  if (div.querySelector(".dice-roll, .chat-card, table, img, video")) return "";
  div.querySelectorAll("rt, rp").forEach(el => el.remove());
  const text = (div.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/* ---------------- 무대 ---------------- */

const Stage = {
  el: null,
  speech: new Map(),   // actorId -> { text, timer }
  speaker: null,       // actorId
  speakerTimer: null,
  shift: false,

  init() {
    window.addEventListener("resize", () => this.layout());
    window.addEventListener("keydown", e => { if (e.key === "Shift") this.shift = true; });
    window.addEventListener("keyup", e => { if (e.key === "Shift") this.shift = false; });
    window.addEventListener("blur", () => { this.shift = false; });
    document.addEventListener("pointerdown", e => {
      if (!e.target.closest?.(".gls-menu")) this.closeMenu();
    }, true);
    this.render();
  },

  ensureEl() {
    if (this.el?.isConnected) return this.el;
    const el = document.createElement("div");
    el.id = "gls-stage";
    el.innerHTML = `<div class="gls-col gls-pc-left"></div><div class="gls-col gls-pc-right"></div><div class="gls-npc"></div>`;
    const board = document.getElementById("board");
    if (board?.parentElement) board.insertAdjacentElement("afterend", el);
    else document.body.prepend(el);
    el.addEventListener("contextmenu", e => this.onContext(e));
    el.addEventListener("dblclick", e => this.onDblClick(e));
    this.el = el;
    return el;
  },

  /** 캔버스 가운데 영역(좌우 UI를 뺀 부분)에 맞춘다. */
  viewport() {
    const mid = document.getElementById("ui-middle");
    if (mid) {
      const r = mid.getBoundingClientRect();
      if (r.width > 100 && r.height > 100) return r;
    }
    const left = document.getElementById("ui-left")?.getBoundingClientRect().right ?? 0;
    const sb = document.getElementById("sidebar")?.getBoundingClientRect().left ?? window.innerWidth;
    return { left, top: 0, width: Math.max(200, sb - left), height: window.innerHeight };
  },

  render() {
    if (!game.ready) return;
    const el = this.ensureEl();
    const scene = canvas?.scene;
    const data = getData(scene);
    const show = !!scene && data.enabled && game.settings.get(MOD, "showStage");
    el.classList.toggle("gls-off", !show);
    if (!show) return;

    const isGM = game.user.isGM;
    const pcs = effectivePcs(data).slice(0, PC_MAX);
    const npcs = data.npcs.slice(0, NPC_MAX);
    const speakingAny = !!this.speaker;

    const card = (side, slot, i) => {
      const actor = resolveActor(slot?.uuid);
      if (!actor) return "";
      const visible = slot.visible !== false;
      if (!visible && !isGM) return "";
      const id = baseId(actor);
      const sp = this.speech.get(id);
      const speaking = this.speaker === id;
      const focus = data.focus && data.focus === slot.uuid;
      const cls = [
        "gls-card", side,
        speaking ? "speaking" : "",
        focus ? "focus" : "",
        (!visible) ? "gm-hidden" : "",
        (speakingAny && !speaking && game.settings.get(MOD, "dimOthers")) || (data.focus && !focus) ? "dim" : ""
      ].filter(Boolean).join(" ");
      const img = slot.image || actor.img;
      const bubble = sp && game.settings.get(MOD, "bubbles")
        ? `<div class="gls-bubble"><span class="gls-bubble-name">${escapeHtml(actor.name)}</span>${escapeHtml(sp.text)}</div>` : "";
      return `<div class="${cls}" data-side="${side}" data-index="${i}" data-uuid="${escapeHtml(slot.uuid)}">
        <div class="gls-frame"><img src="${escapeHtml(img)}" class="${slot.mirror ? "mirror" : ""}" draggable="false"></div>
        <div class="gls-name">${escapeHtml(actor.name)}</div>
        ${bubble}
      </div>`;
    };

    // PC: 홀수 칸(1·3·5)은 왼쪽, 짝수 칸(2·4·6)은 오른쪽. NPC: 아래 가운데 무리.
    const pcCards = pcs.map((s, i) => [i, card("pc", s, i)]).filter(([, h]) => h);
    el.querySelector(".gls-pc-left").innerHTML = pcCards.filter(([i]) => i % 2 === 0).map(([, h]) => h).join("");
    el.querySelector(".gls-pc-right").innerHTML = pcCards.filter(([i]) => i % 2 === 1).map(([, h]) => h).join("");
    const npcCards = npcs.map((s, i) => card("npc", s, i)).filter(Boolean);
    const rows = [npcCards.slice(0, 2), npcCards.slice(2, 4)].filter(r => r.length);
    const cluster = el.querySelector(".gls-npc");
    cluster.innerHTML = rows.map(r => `<div class="gls-npc-row">${r.join("")}</div>`).join("");
    cluster.dataset.count = String(npcCards.length);
    // 말풍선 방향: 혼자면 위, 둘 이상이면 왼쪽 줄은 왼쪽으로, 오른쪽 줄은 오른쪽으로, 위 줄 한 명은 위로.
    cluster.querySelectorAll(".gls-npc-row").forEach(row => {
      const cards = [...row.children];
      cards.forEach((c, k) => {
        c.dataset.bubble = cards.length === 1 ? "up" : (k === 0 ? "left" : "right");
      });
    });
    this.layout();
  },

  layout() {
    const el = this.el;
    if (!el || el.classList.contains("gls-off")) return;
    const r = this.viewport();
    const top = 48, gap = 10;
    // 아래쪽은 핫바 위까지만 쓴다.
    const hb = document.getElementById("hotbar")?.getBoundingClientRect();
    const rBottom = r.top + r.height;
    const bottom = hb && hb.height > 0 && hb.top < rBottom ? Math.max(24, rBottom - hb.top + 12) : 96;
    Object.assign(el.style, {
      left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`
    });
    const avail = Math.max(120, r.height - top - bottom);
    const want = window.innerHeight * game.settings.get(MOD, "cardHeight") / 100;
    for (const col of el.querySelectorAll(".gls-pc-left, .gls-pc-right")) {
      const n = Math.max(2, col.children.length);
      const h = Math.max(70, Math.min(want, (avail - gap * (n - 1)) / n));
      col.style.setProperty("--gls-h", `${Math.floor(h)}px`);
      col.style.top = `${top}px`;
    }
    const cluster = el.querySelector(".gls-npc");
    const rows = cluster.children.length || 1;
    const nh = Math.max(70, Math.min(want, (avail * 0.62 - gap * (rows - 1)) / rows));
    cluster.style.setProperty("--gls-h", `${Math.floor(nh)}px`);
    cluster.style.bottom = `${bottom}px`;
  },

  /* ---- 말풍선 ---- */

  showSpeech(actor, text) {
    const id = baseId(actor);
    if (!id || !text) return;
    const ms = Math.min(20000, game.settings.get(MOD, "bubbleSeconds") * 1000 + text.length * 60);
    const prev = this.speech.get(id);
    if (prev?.timer) clearTimeout(prev.timer);
    const timer = setTimeout(() => {
      this.speech.delete(id);
      if (this.speaker === id) this.speaker = null;
      this.render();
    }, ms);
    this.speech.set(id, { text, timer });
    this.speaker = id;
    this.render();
  },

  findSlot(actor) {
    const id = baseId(actor);
    if (!id) return null;
    const data = getData();
    const all = [...effectivePcs(data).map(s => ["pc", s]), ...data.npcs.map(s => ["npc", s])];
    return all.find(([, s]) => baseId(resolveActor(s.uuid)) === id) ?? null;
  },

  async onChat(message) {
    const data = getData();
    if (!canvas?.scene || !data.enabled) return;
    if (!message.visible) return;
    if (message.isRoll || message.rolls?.length) return;
    const OOC = CONST.CHAT_MESSAGE_STYLES?.OOC;
    if (OOC !== undefined && message.style === OOC) return;
    const actor = ChatMessage.getSpeakerActor(message.speaker);
    if (!actor) return;
    const text = messageToSpeech(message);
    if (!text) return;

    let slot = this.findSlot(actor);
    if (!slot && game.settings.get(MOD, "autoNpc") && message.author?.isGM) {
      if (message.author.id === game.user.id) await api.addNpc(actor);
      slot = ["npc", { uuid: actor.uuid }];
    }
    if (!slot) return;
    this.showSpeech(actor, text);
  },

  /* ---- GM 조작 ---- */

  onDblClick(e) {
    const c = e.target.closest(".gls-card");
    if (!c) return;
    const actor = resolveActor(c.dataset.uuid);
    if (actor?.testUserPermission(game.user, "OBSERVER")) actor.sheet.render(true);
  },

  onContext(e) {
    const c = e.target.closest(".gls-card");
    if (!c || !game.user.isGM) return;
    e.preventDefault();
    const side = c.dataset.side;
    const index = Number(c.dataset.index);
    const data = getData();
    const list = side === "pc" ? [...effectivePcs(data)] : [...data.npcs];
    const slot = list[index];
    if (!slot) return;
    const key = side === "pc" ? "pcs" : "npcs";
    const commit = () => saveData({ [key]: list });
    const items = [
      [slot.visible === false ? "플레이어에게 보이기" : "플레이어에게 숨기기", "fa-eye", () => { list[index] = { ...slot, visible: slot.visible === false }; commit(); }],
      ["좌우 반전", "fa-left-right", () => { list[index] = { ...slot, mirror: !slot.mirror }; commit(); }],
      [data.focus === slot.uuid ? "강조 해제" : "이 인물 강조", "fa-star", () => saveData({ focus: data.focus === slot.uuid ? null : slot.uuid })],
      ["앞으로", "fa-arrow-up", () => { if (index > 0) { [list[index - 1], list[index]] = [list[index], list[index - 1]]; commit(); } }],
      ["뒤로", "fa-arrow-down", () => { if (index < list.length - 1) { [list[index + 1], list[index]] = [list[index], list[index + 1]]; commit(); } }],
      ["무대에서 내리기", "fa-xmark", () => { list.splice(index, 1); commit(); }]
    ];
    this.openMenu(e.clientX, e.clientY, items);
  },

  openMenu(x, y, items) {
    this.closeMenu();
    const m = document.createElement("div");
    m.className = "gls-menu";
    m.innerHTML = items.map(([label, icon], i) =>
      `<div class="gls-menu-item" data-i="${i}"><i class="fa-solid ${icon}"></i> ${escapeHtml(label)}</div>`).join("");
    m.addEventListener("click", ev => {
      const it = ev.target.closest(".gls-menu-item");
      if (!it) return;
      items[Number(it.dataset.i)][2]();
      this.closeMenu();
    });
    document.body.appendChild(m);
    const r = m.getBoundingClientRect();
    m.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
    m.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
    this.menu = m;
  },

  closeMenu() {
    this.menu?.remove();
    this.menu = null;
  },

  onCanvasDrop(data, event) {
    if (!game.user.isGM || data?.type !== "Actor") return;
    if (!getData().enabled || !game.settings.get(MOD, "dropToStage")) return;
    if (this.shift || event?.shiftKey) return;
    const ref = data.uuid ?? (data.id ? `Actor.${data.id}` : null);
    const actor = resolveActor(ref);
    if (!actor) return;
    // 플레이어가 소유한 캐릭터는 PC 칸, 나머지는 NPC 칸.
    if (actor.hasPlayerOwner) api.addPc(actor);
    else api.addNpc(actor);
    return false;
  }
};

/* ---------------- 장면 관리 창 ---------------- */

async function openManager() {
  if (!game.user.isGM) return ui.notifications.warn("GM만 쓸 수 있어요.");
  const scene = canvas?.scene;
  if (!scene) return;
  const data = getData(scene);
  const pcs = effectivePcs(data);
  const actors = game.actors.contents
    .slice()
    .sort((a, b) => (a.folder?.name ?? "").localeCompare(b.folder?.name ?? "") || a.name.localeCompare(b.name));
  const options = sel => [`<option value="">(비움)</option>`]
    .concat(actors.map(a => `<option value="${a.uuid}" ${a.uuid === sel ? "selected" : ""}>${escapeHtml((a.folder ? a.folder.name + " / " : "") + a.name)}</option>`))
    .join("");
  const pcRows = Array.from({ length: PC_MAX }, (_, i) =>
    `<div class="form-group"><label>PC ${i + 1}</label><select name="pc${i}">${options(pcs[i]?.uuid)}</select></div>`).join("");
  const npcRows = Array.from({ length: NPC_MAX }, (_, i) =>
    `<div class="form-group"><label>NPC ${i + 1}</label><select name="npc${i}">${options(data.npcs[i]?.uuid)}</select></div>`).join("");
  const content = `<div class="gls-manager">
    <div class="form-group"><label>이 장면에서 무대 켜기</label><input type="checkbox" name="enabled" ${data.enabled ? "checked" : ""}></div>
    <h3>PC (홀수 왼쪽 · 짝수 오른쪽)</h3>${pcRows}
    <div class="form-group"><label>이 PC 구성을 모든 장면 기본값으로</label><input type="checkbox" name="asDefault"></div>
    <h3>NPC (아래 가운데)</h3>${npcRows}
    <p class="hint">액터 탭에서 캔버스로 끌어다 놓아도 올라가요. 플레이어 캐릭터는 PC 칸(네 귀퉁이), 나머지는 NPC 칸(아래 가운데). 초상화를 우클릭하면 숨기기·반전·강조·내리기.</p>
  </div>`;

  const DialogV2 = foundry.applications.api.DialogV2;
  const result = await DialogV2.wait({
    window: { title: `가스등 무대 · ${scene.name}` },
    position: { width: 480 },
    content,
    buttons: [
      {
        action: "save", label: "저장", icon: "fa-solid fa-check", default: true,
        callback: (event, button) => {
          const f = button.form.elements;
          const keep = (list, uuid) => {
            if (!uuid) return null;
            const old = list.find(s => s.uuid === uuid);
            return old ?? { uuid, visible: true };
          };
          return {
            enabled: f.enabled.checked,
            asDefault: f.asDefault.checked,
            pcs: Array.from({ length: PC_MAX }, (_, i) => keep(pcs, f[`pc${i}`].value)).filter(Boolean),
            npcs: Array.from({ length: NPC_MAX }, (_, i) => keep(data.npcs, f[`npc${i}`].value)).filter(Boolean)
          };
        }
      },
      { action: "auto", label: "플레이어 캐릭터로 PC 채우기", icon: "fa-solid fa-users", callback: () => "auto" },
      { action: "cancel", label: "취소" }
    ],
    rejectClose: false
  });

  if (!result || result === "cancel") return;
  if (result === "auto") {
    const auto = game.users.filter(u => !u.isGM && u.character).map(u => ({ uuid: u.character.uuid, visible: true }));
    await saveData({ pcs: auto }, scene);
    return;
  }
  if (result.asDefault) {
    await game.settings.set(MOD, "pcSlots", result.pcs);
    await saveData({ enabled: result.enabled, pcs: null, npcs: result.npcs }, scene);
  } else {
    await saveData({ enabled: result.enabled, pcs: result.pcs, npcs: result.npcs }, scene);
  }
}

/* ---------------- API (매크로용) ---------------- */

const api = {
  /** 무대 켜기/끄기 */
  async setEnabled(on) { await saveData({ enabled: !!on }); },
  async toggle() { await saveData({ enabled: !getData().enabled }); },

  /** NPC 올리기/내리기. actor 자리에는 액터, UUID, ID, 이름 모두 됩니다. */
  async addNpc(ref, { visible = true } = {}) {
    const actor = resolveActor(ref);
    if (!actor) return ui.notifications.warn("액터를 찾지 못했어요.");
    const d = getData();
    if (d.npcs.some(s => baseId(resolveActor(s.uuid)) === actor.id)) return;
    const npcs = [...d.npcs, { uuid: actor.uuid, visible }];
    while (npcs.length > NPC_MAX) npcs.shift();
    await saveData({ npcs });
  },
  async removeNpc(ref) {
    const actor = resolveActor(ref);
    const d = getData();
    await saveData({ npcs: d.npcs.filter(s => baseId(resolveActor(s.uuid)) !== actor?.id) });
  },
  async toggleNpc(ref) {
    const actor = resolveActor(ref);
    if (!actor) return;
    const on = getData().npcs.some(s => baseId(resolveActor(s.uuid)) === actor.id);
    return on ? this.removeNpc(actor) : this.addNpc(actor);
  },
  async clearNpcs() { await saveData({ npcs: [], focus: null }); },

  /** PC 칸 */
  async addPc(ref) {
    const actor = resolveActor(ref);
    if (!actor) return;
    const d = getData();
    const pcs = [...effectivePcs(d)];
    if (pcs.some(s => baseId(resolveActor(s.uuid)) === actor.id)) return;
    pcs.push({ uuid: actor.uuid, visible: true });
    while (pcs.length > PC_MAX) pcs.shift();
    await saveData({ pcs });
  },
  async setPcs(refs) {
    const pcs = refs.map(resolveActor).filter(Boolean).slice(0, PC_MAX).map(a => ({ uuid: a.uuid, visible: true }));
    await saveData({ pcs });
  },

  /** 강조(null이면 해제) */
  async setFocus(ref) {
    const actor = ref ? resolveActor(ref) : null;
    await saveData({ focus: actor?.uuid ?? null });
  },

  /** 채팅 없이 이 화면에만 말풍선 띄우기 */
  say(ref, text) { const a = resolveActor(ref); if (a) Stage.showSpeech(a, String(text)); },

  /** 지금 무대에 있는 NPC 액터 목록 */
  npcs() { return getData().npcs.map(s => resolveActor(s.uuid)).filter(Boolean); },
  pcs() { return effectivePcs(getData()).map(s => resolveActor(s.uuid)).filter(Boolean); },

  openManager,
  refresh: () => Stage.render()
};

/* ---------------- 훅 ---------------- */

Hooks.once("ready", () => {
  game.gaslightStage = api;
  game.modules.get(MOD).api = api;
  Stage.init();
});

Hooks.on("canvasReady", () => {
  Stage.speech.forEach(s => clearTimeout(s.timer));
  Stage.speech.clear();
  Stage.speaker = null;
  Stage.render();
});

Hooks.on("updateScene", (scene, diff) => {
  if (scene.id !== canvas?.scene?.id) return;
  if (foundry.utils.hasProperty(diff, `flags.${MOD}`) || foundry.utils.hasProperty(diff, `flags.-=${MOD}`)) Stage.render();
});

Hooks.on("updateActor", (actor, diff) => {
  if ("img" in diff || "name" in diff) Stage.render();
});

Hooks.on("updateUser", (user, diff) => {
  if ("character" in diff) Stage.render();
});

Hooks.on("createChatMessage", message => Stage.onChat(message));

Hooks.on("dropCanvasData", (cv, data, event) => Stage.onCanvasDrop(data, event));

Hooks.on("collapseSidebar", () => setTimeout(() => Stage.layout(), 250));
Hooks.on("renderSidebar", () => setTimeout(() => Stage.layout(), 250));

Hooks.on("getSceneControlButtons", controls => {
  if (!game.user.isGM) return;
  const tokens = Array.isArray(controls) ? controls.find(c => c.name === "token" || c.name === "tokens") : (controls.tokens ?? controls.token);
  if (!tokens) return;
  const enabled = canvas?.scene ? getData().enabled : false;
  const tools = [
    {
      name: "gls-toggle", title: "가스등 무대 켜기/끄기", icon: "fa-solid fa-masks-theater",
      toggle: true, active: enabled, order: 90,
      onChange: (event, active) => api.setEnabled(active),
      onClick: () => api.toggle()
    },
    {
      name: "gls-manager", title: "가스등 무대 설정", icon: "fa-solid fa-users-rectangle",
      button: true, order: 91,
      onChange: () => openManager(),
      onClick: () => openManager()
    }
  ];
  if (Array.isArray(tokens.tools)) {
    // v12 방식
    for (const t of tools) { delete t.onChange; tokens.tools.push(t); }
  } else {
    // v13+ 방식
    for (const t of tools) { delete t.onClick; tokens.tools[t.name] = t; }
  }
});
