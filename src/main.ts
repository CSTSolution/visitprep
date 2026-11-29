import "./style.css";
import { ensureUser, loadConfig, type AppConfig } from "./firebase";
import {
  deviceStatus,
  prepareDevice,
  readLabel,
  scanPii,
  writeBrief,
  type DeviceStatus,
  type LabelRead,
  type VisitBrief,
} from "./ai";
import { redact, rehydrate, unknownPlaceholders, type PiiKind, type Redaction } from "./redact";
import { listRedactedBriefs, saveRedactedBrief, takeCloudCredit } from "./usage";
import { SAMPLE_NOTES } from "./sample";

// ---------- State ----------

interface State {
  cfg: AppConfig | null;
  device: DeviceStatus;
  notes: string;
  photo: { base64: string; mimeType: string; url: string } | null;
  flagged: Array<{ text: string; kind: PiiKind }>;
  shared: Set<string>; // originals the user chose to share
  meds: LabelRead["medications"];
  scanSource: string;
  labelSource: string;
  redacted: string;
  redactions: Redaction[];
  brief: VisitBrief | null;
}

const state: State = {
  cfg: null,
  device: "unsupported",
  notes: "",
  photo: null,
  flagged: [],
  shared: new Set(),
  meds: [],
  scanSource: "",
  labelSource: "",
  redacted: "",
  redactions: [],
  brief: null,
};

// ---------- DOM helpers ----------

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function badge(source: string): string {
  if (source === "on_device") return `<span class="badge device">On device</span>`;
  if (source === "in_cloud") return `<span class="badge cloud">Cloud · redacted text only</span>`;
  if (source === "local_rules") return `<span class="badge local">Local rules</span>`;
  return "";
}

function show(step: 1 | 2 | 3) {
  for (const n of [1, 2, 3]) {
    $(`step-${n}`).hidden = n !== step;
    document.querySelector(`.steps li[data-step="${n}"]`)?.classList.toggle("active", n === step);
    document.querySelector(`.steps li[data-step="${n}"]`)?.classList.toggle("done", n < step);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function busy(btn: HTMLButtonElement, label: string | null) {
  if (label) {
    // Keep the original label across chained busy states.
    if (!btn.disabled) btn.dataset.label = btn.textContent ?? "";
    btn.textContent = label;
    btn.disabled = true;
  } else {
    btn.textContent = btn.dataset.label ?? btn.textContent;
    btn.disabled = false;
  }
}

function msg(id: string, text: string, kind: "error" | "info" = "error") {
  const el = $(id);
  el.textContent = text;
  el.className = `msg ${kind}`;
}

// ---------- Device status chip ----------

async function refreshDevice() {
  state.device = await deviceStatus();
  const chip = $("device-chip");
  const text: Record<DeviceStatus, string> = {
    available: "Gemini Nano ready on this device",
    downloadable: "On-device AI: download needed (one time)",
    downloading: "On-device AI downloading…",
    unavailable: "On-device AI not available here",
    unsupported: "Open in desktop Chrome for on-device AI",
  };
  chip.textContent = text[state.device];
  chip.className = `chip ${state.device === "available" ? "ok" : state.device.startsWith("download") ? "warn" : "off"}`;
  $<HTMLInputElement>("photo").disabled = !canUseDevice();
}

const canUseDevice = () => ["available", "downloadable", "downloading"].includes(state.device);

// ---------- Step 1: notes ----------

const notesEl = $<HTMLTextAreaElement>("notes");
const maxChars = () => state.cfg?.maxInputChars ?? 4000;

function updateCount() {
  $("count").textContent = `${notesEl.value.length} / ${maxChars()}`;
  $("count").classList.toggle("over", notesEl.value.length > maxChars());
}
notesEl.addEventListener("input", updateCount);

$("sample").addEventListener("click", () => {
  notesEl.value = SAMPLE_NOTES;
  updateCount();
});

$<HTMLInputElement>("photo").addEventListener("change", async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) {
    state.photo = null;
    $("photo-preview").innerHTML = "";
    return;
  }
  if (!/^image\/(png|jpeg)$/.test(file.type) || file.size > 6 * 1024 * 1024) {
    msg("step1-msg", "Use a PNG or JPEG photo under 6 MB.");
    return;
  }
  const dataUrl = await new Promise<string>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.readAsDataURL(file);
  });
  state.photo = { base64: dataUrl.split(",")[1], mimeType: file.type, url: dataUrl };
  $("photo-preview").innerHTML = `<img src="${dataUrl}" alt="Medicine label preview" /><span class="small muted">Stays on this device</span>`;
});

$("check").addEventListener("click", async () => {
  const btn = $<HTMLButtonElement>("check");
  const notes = notesEl.value.trim();
  msg("step1-msg", "");
  if (notes.length < 20) return msg("step1-msg", "Write a little more first, a few sentences is enough.");
  if (notes.length > maxChars()) return msg("step1-msg", `Please keep notes under ${maxChars()} characters.`);

  state.notes = notes;
  state.flagged = [];
  state.meds = [];
  state.shared.clear();
  state.labelSource = "";

  try {
    if (canUseDevice()) {
      if (state.device !== "available") {
        busy(btn, "Getting on-device AI ready… 0%");
        await prepareDevice((p) => (btn.textContent = `Getting on-device AI ready… ${Math.round(p * 100)}%`));
        await refreshDevice();
      }
      busy(btn, "Checking on this device…");
      const scan = await scanPii(notes);
      state.flagged = scan.data.spans;
      state.scanSource = scan.source;
      if (state.photo) {
        busy(btn, "Reading the label on this device…");
        const label = await readLabel(state.photo);
        state.meds = label.data.medications;
        state.labelSource = label.source;
      }
    } else {
      // No Gemini Nano: deterministic rules only, and we say so.
      state.scanSource = "local_rules";
    }
  } catch (err) {
    console.warn("On-device step failed, using local rules", err);
    state.scanSource = "local_rules";
  } finally {
    busy(btn, null);
  }

  renderReview();
  show(2);
});

// ---------- Step 2: private check ----------

function recompute() {
  const flagged = state.flagged.filter((f) => !state.shared.has(f.text.trim().toLowerCase()));
  const result = redact(state.notes, flagged);
  // Pattern hits the user chose to share are put back.
  let text = result.text;
  const kept: Redaction[] = [];
  for (const r of result.redactions) {
    if (state.shared.has(r.original.toLowerCase())) text = text.split(r.placeholder).join(r.original);
    else kept.push(r);
  }
  state.redacted = text;
  state.redactions = kept;
  return result.redactions;
}

function ledgerText(): string {
  const meds = state.meds.map((m) => `- ${m.name} ${m.strength} — ${m.directions}`).join("\n");
  return meds ? `${state.redacted}\n\nFrom label photo:\n${meds}` : state.redacted;
}

function renderReview() {
  const all = recompute();
  $("scan-badge").innerHTML = badge(state.scanSource);
  if (state.scanSource === "local_rules") {
    msg(
      "step2-msg",
      "On-device AI isn't available, so only phone numbers, emails and ID numbers were caught automatically. Please hide names and addresses yourself below.",
      "info",
    );
  } else msg("step2-msg", "");

  const list = $("redactions");
  list.innerHTML = all.length
    ? all
        .map((r) => {
          const shared = state.shared.has(r.original.toLowerCase());
          return `<li><label><input type="checkbox" data-original="${esc(r.original)}" ${shared ? "" : "checked"} />
            <span class="kind">${esc(r.kind.replace(/_/g, " ").toLowerCase())}</span>
            <span class="orig">${esc(r.original)}</span>
            <span class="arrow">→</span><code>${shared ? "shared" : esc(r.placeholder)}</code></label></li>`;
        })
        .join("")
    : `<li class="muted">Nothing personal was found. Add anything you want hidden below.</li>`;

  $("meds-block").hidden = state.meds.length === 0;
  $("label-badge").innerHTML = badge(state.labelSource);
  $("meds").innerHTML = state.meds
    .map((m) => `<li><strong>${esc(m.name)}</strong> ${esc(m.strength)} <span class="muted">${esc(m.directions)}</span></li>`)
    .join("");

  $("ledger").innerHTML = esc(ledgerText()).replace(/\[[A-Z_]+_\d+\]/g, (p) => `<mark>${p}</mark>`);
}

$("redactions").addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  const original = (input.dataset.original ?? "").toLowerCase();
  if (input.checked) state.shared.delete(original);
  else state.shared.add(original);
  renderReview();
});

$("add-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("add-text");
  const text = input.value.trim();
  if (text.length < 2) return;
  if (!state.notes.toLowerCase().includes(text.toLowerCase())) {
    msg("step2-msg", `"${text}" isn't in your notes.`);
    return;
  }
  state.flagged.push({ text, kind: "OTHER" });
  state.shared.delete(text.toLowerCase());
  input.value = "";
  renderReview();
});

$("back-1").addEventListener("click", () => show(1));

$("make").addEventListener("click", async () => {
  const btn = $<HTMLButtonElement>("make");
  msg("step2-msg", "");
  if (!state.cfg) state.cfg = await loadConfig();
  const language = $<HTMLSelectElement>("language").value;
  try {
    busy(btn, "Writing your brief…");
    const user = await ensureUser();
    const left = await takeCloudCredit(user.uid, state.cfg.dailyCloudBriefs);
    const result = await writeBrief(state.cfg, state.redacted, state.meds, language);
    const strays = unknownPlaceholders(JSON.stringify(result.data), state.redactions);
    if (strays.length) console.warn("Model invented placeholders", strays);
    state.brief = result.data;
    renderBrief(result.source, left);
    show(3);
  } catch (err) {
    console.error(err);
    msg("step2-msg", (err as Error).message || "Something went wrong writing the brief. Please try again.");
  } finally {
    busy(btn, null);
  }
});

// ---------- Step 3: brief ----------

function renderBrief(source: string, left: number) {
  const b = state.brief!;
  const r = (s: string) => esc(rehydrate(s, state.redactions));
  const list = (items: string[]) => (items.length ? `<ul>${items.map((i) => `<li>${r(i)}</li>`).join("")}</ul>` : `<p class="muted">—</p>`);

  $("brief-badge").innerHTML = `${badge(source)}<span class="small muted"> · ${left} left today</span>`;
  $("brief").innerHTML = `
    <h3>Why I'm here</h3><p>${r(b.summary)}</p>
    <h3>Timeline</h3>
    ${b.timeline.length ? `<table><tbody>${b.timeline.map((t) => `<tr><th>${r(t.when)}</th><td>${r(t.what)}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">—</p>`}
    <h3>Medicines</h3>
    ${b.medications.length ? `<ul>${b.medications.map((m) => `<li><strong>${r(m.name)}</strong> ${r(m.how)} <span class="muted">${r(m.notes)}</span></li>`).join("")}</ul>` : `<p class="muted">—</p>`}
    <h3>Questions to ask</h3>${list(b.questions)}
    <h3>Also tell the doctor</h3>${list(b.mention)}
    <p class="small muted print-only">Prepared with VisitPrep. Personal details were filled in on my own device.</p>`;
  $("cloud-saw").innerHTML = esc(ledgerText()).replace(/\[[A-Z_]+_\d+\]/g, (p) => `<mark>${p}</mark>`);
  $<HTMLInputElement>("save").checked = false;
}

$("back-2").addEventListener("click", () => show(2));
$("print").addEventListener("click", () => window.print());

$<HTMLInputElement>("save").addEventListener("change", async (e) => {
  const box = e.target as HTMLInputElement;
  if (!box.checked || !state.brief) return;
  try {
    const user = await ensureUser();
    await saveRedactedBrief(user.uid, state.brief, $<HTMLSelectElement>("language").value);
    msg("step3-msg", "Saved. Only the redacted version is stored.", "info");
    box.disabled = true;
    renderHistory();
  } catch (err) {
    box.checked = false;
    msg("step3-msg", (err as Error).message);
  }
});

async function renderHistory() {
  try {
    const user = await ensureUser();
    const items = await listRedactedBriefs(user.uid);
    $("history-card").hidden = items.length === 0;
    $("history").innerHTML = items
      .map((i) => `<li><span class="badge local">${esc(i.language)}</span> ${esc(i.brief.summary.slice(0, 140))}…</li>`)
      .join("");
  } catch {
    // History is optional.
  }
}

// ---------- Boot ----------

updateCount();
refreshDevice();
loadConfig().then((cfg) => {
  state.cfg = cfg;
  updateCount();
});
renderHistory();
