import { deleteExperiment as deleteSavedExperiment, getExperiments, getSettings, importBackup, putExperiment, putSettings, seedExampleIfNew } from "./database.js";
import { parseBackup } from "./backup.js";
import { chartData, chartFilename, chartTitle, drawChart, drawFollowUpChart, followUpChartData, followUpChartFilename } from "./chart.js";
import { EXPERIMENT_COUNT_KEY, countKey, emptySideTotals, enteredCount, hasAllTotals, isBloodFedCount, isEmptySide, resolvedCount, sideTotal } from "./counts.js";
import { DEFAULT_SAMPLE_MINUTES, isSampleSchedule, sampleSchedule } from "./schedule.js";
import { complementaryCount, isFollowUpCounts } from "./follow-up.js";
import { NONE_SUBJECT } from "./types.js";
function findAppContainer() {
    const container = document.querySelector("#app");
    if (!container) {
        throw new Error("The app container is missing from index.html.");
    }
    return container;
}
const app = findAppContainer();
const DEFAULT_SETTINGS = {
    key: "lists",
    exposureTypes: ["Control", "TF", "TCW", "AMI"],
    mosquitoTypes: ["KS", "TS", "KDR_995", "KDR_1014", "AE_CAYMAN", "AE_NEW_ORLEANS"],
    sampleMinutes: DEFAULT_SAMPLE_MINUTES,
};
function settingsWithDefaults(savedSettings) {
    return {
        ...(savedSettings ?? DEFAULT_SETTINGS),
        mosquitoTypes: savedSettings?.mosquitoTypes.length
            ? savedSettings.mosquitoTypes
            : [...DEFAULT_SETTINGS.mosquitoTypes],
        sampleMinutes: savedSettings?.sampleMinutes ?? DEFAULT_SAMPLE_MINUTES,
    };
}
const WINDOWS = [1, 2, 3, 4];
// Test mode: open the app with ?test=1 and each sample is ready immediately.
// The clock never runs past the next scheduled sample, so nothing is skipped.
const TEST_MODE = new URLSearchParams(window.location.search).has("test");
const BRAND_LABEL = TEST_MODE ? "Data entry (Test mode)" : "Data entry";
document.title = TEST_MODE ? "PG Data Entry (Test Mode)" : "PG Data Entry";
function elapsedMs(experiment, startedAt) {
    const real = Date.now() - startedAt;
    return TEST_MODE ? Math.max(real, nextMinute(experiment) * 60_000) : real;
}
let screen = "home";
let experiments = [];
let settings = DEFAULT_SETTINGS;
let currentId = null;
let clockId;
let setupSubjectDrafts = emptyWindowSubjects();
let sampleDraft = null;
let chartSmooth = false;
let chartAverages = false;
function errorMessage(error) {
    return error instanceof Error ? error.message : "An unexpected error occurred.";
}
function showError(error) {
    const message = app.querySelector("#error-message");
    if (message) {
        message.textContent = errorMessage(error);
        message.hidden = false;
    }
    else {
        window.alert(errorMessage(error));
    }
}
function run(action) {
    void action().catch(showError);
}
function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}
function localDate() {
    const now = new Date();
    const offset = now.getTimezoneOffset() * 60_000;
    return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}
function localTime() {
    return new Date().toTimeString().slice(0, 5);
}
function formatDate(date) {
    if (!date)
        return "Date not set";
    return new Date(`${date}T00:00:00`).toLocaleDateString();
}
function makeId() {
    // Generate a UUID so experiments remain identifiable if their titles are edited.
    if (typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function getExperiment(id = currentId) {
    const experiment = experiments.find((item) => item.id === id);
    if (!experiment) {
        throw new Error("That experiment could not be found. Return to the experiment list and try again.");
    }
    return experiment;
}
async function saveExperiment(experiment) {
    const saved = { ...experiment, updatedAt: Date.now() };
    await putExperiment(saved);
    experiments = [...experiments.filter((item) => item.id !== saved.id), saved]
        .sort((a, b) => b.createdAt - a.createdAt);
}
function optionList(values, selected = "") {
    return values.map((value) => `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(value)}</option>`).join("");
}
function selectField(label, name, values, selected, required = false, attributes = "") {
    return `<label class="field">
    <span>${escapeHtml(label)}</span>
    <select name="${name}"${required ? " required" : ""} ${attributes}>
      <option value="">Choose…</option>${optionList(values, selected)}
    </select>
  </label>`;
}
function textField(label, name, value, type = "text", attributes = "") {
    return `<label class="field">
    <span>${escapeHtml(label)}</span>
    <input name="${name}" type="${type}" value="${escapeHtml(value)}" ${attributes} />
  </label>`;
}
function conditionField(label, name, options, selected) {
    return `<fieldset class="condition-field"><legend>${escapeHtml(label)}</legend>
    <div class="condition-options">${options.map(([value, text]) => `<label><input type="radio" name="${name}" value="${escapeHtml(value)}"${value === selected ? " checked" : ""} /> ${escapeHtml(text)}</label>`).join("")}</div>
  </fieldset>`;
}
function windowSubjectsHtml(cageType, subjects) {
    const mosquitoTypes = [...new Set([NONE_SUBJECT, ...settings.mosquitoTypes])];
    const notice = settings.mosquitoTypes.length === 0
        ? `<p class="notice">Add a mosquito type in Config Lists for occupied cages. Choose NONE for an empty cage.</p>`
        : "";
    const windowsHtml = WINDOWS.map((windowNumber) => {
        const window = subjects[windowNumber];
        const fields = cageType === "single"
            ? selectField(`Window ${windowNumber} mosquito type`, `subject_${windowNumber}_single`, mosquitoTypes, window.single, true)
            : `<div class="field-row">
          ${selectField(`Window ${windowNumber} left`, `subject_${windowNumber}_left`, mosquitoTypes, window.left, true)}
          ${selectField(`Window ${windowNumber} right`, `subject_${windowNumber}_right`, mosquitoTypes, window.right, true)}
        </div>`;
        return `<section class="subject-window${windowNumber % 2 ? " window-odd" : ""}"><h3>Window ${windowNumber}</h3>${fields}</section>`;
    }).join("");
    return `${notice}${windowsHtml}`;
}
function emptyWindowSubjects() {
    return {
        1: { single: "", left: "", right: "" },
        2: { single: "", left: "", right: "" },
        3: { single: "", left: "", right: "" },
        4: { single: "", left: "", right: "" },
    };
}
function renderFrame(content, title = "Experiments") {
    if (clockId !== undefined) {
        window.clearInterval(clockId);
        clockId = undefined;
    }
    app.innerHTML = `<header class="topbar">
      <button class="brand" type="button" data-action="home" aria-label="Go to experiment list">
        <span class="brand-mark">PG</span><span>${BRAND_LABEL}</span>
      </button>
      <nav aria-label="Main navigation">
        <button class="nav-button" type="button" data-action="home">Experiments</button>
        <button class="nav-button" type="button" data-action="settings">Config Lists</button>
      </nav>
    </header>
    <main class="page">
      <div id="error-message" class="error-message" role="alert" hidden></div>
      <div class="page-heading"><div><p class="eyebrow">MOSQUITO OBSERVATIONS</p><h1>${escapeHtml(title)}</h1></div></div>
      ${content}
    </main>`;
}
function renderHome(message = "") {
    screen = "home";
    const cards = experiments.length
        ? experiments.map((experiment) => `<article class="experiment-card">
        <div class="card-title-row">
          <div><h2>${escapeHtml(experiment.title || "Untitled experiment")}</h2>
            <p class="muted">${escapeHtml(formatDate(experiment.date))} · ${escapeHtml(experiment.operator || "No operator")}</p></div>
          <span class="status status-${experiment.status}">${escapeHtml(experiment.status.replace("-", " "))}</span>
        </div>
        <p>${escapeHtml(experiment.exposure || "No exposure")} · ${experiment.experimentType === "free-flight" ? "Free Flight" : `${escapeHtml(experiment.cageType)} cage`} · ${experiment.timepoints.length}/${totalSamples(experiment)} samples</p>
        <p class="identifier">ID: ${escapeHtml(experiment.id)}</p>
        <div class="button-row">
          <button class="button button-primary" type="button" data-action="open" data-id="${escapeHtml(experiment.id)}">
            ${experiment.status === "in-progress" ? "Continue entry" : experiment.status === "draft" ? "Continue setup" : "View results"}
          </button>
          ${experiment.status === "draft" ? `<button class="button button-secondary" type="button" data-action="edit-setup" data-id="${escapeHtml(experiment.id)}">Edit setup</button>` : ""}
          ${experiment.status === "complete" ? `<button class="button button-secondary" type="button" data-action="csv" data-id="${escapeHtml(experiment.id)}">Export CSV</button>` : ""}
          <button class="button button-danger" type="button" data-action="delete" data-id="${escapeHtml(experiment.id)}" aria-label="Delete experiment ${escapeHtml(experiment.title.trim() || "Untitled experiment")}">Delete</button>
        </div>
      </article>`).join("")
        : `<div class="empty-state"><div class="empty-icon">＋</div><h2>No experiments yet</h2><p>Create an experiment to start recording observations.</p></div>`;
    renderFrame(`${message ? `<p class="notice" role="status">${escapeHtml(message)}</p>` : ""}<div class="toolbar">
      <p class="muted">${experiments.length} saved experiment${experiments.length === 1 ? "" : "s"}</p>
      <div class="button-row">
        <button class="button button-secondary" type="button" data-action="backup">Download backup</button>
        <label class="button button-secondary file-button">Import backup<input id="backup-file" type="file" accept=".json,application/json" /></label>
        <button class="button button-primary" type="button" data-action="new">New experiment</button>
      </div>
    </div>
    <section class="experiment-list" aria-label="Saved experiments">${cards}</section>`);
}
function renderSetup(experiment) {
    screen = "setup";
    currentId = experiment?.id ?? null;
    const selectedCage = experiment && experiment.experimentType !== "free-flight" ? experiment.cageType : "dual";
    const selectedType = experiment?.experimentType ?? "cage-based";
    setupSubjectDrafts = experiment && experiment.experimentType !== "free-flight" ? experiment.windowSubjects : emptyWindowSubjects();
    const exposureTypes = settings.exposureTypes;
    const freeFlightMosquitoType = experiment?.experimentType === "free-flight" ? experiment.mosquitoType : "";
    const selectableMosquitoTypes = settings.mosquitoTypes.filter((type) => type !== NONE_SUBJECT);
    const freeFlightMosquitoTypes = freeFlightMosquitoType && !selectableMosquitoTypes.includes(freeFlightMosquitoType)
        ? [...selectableMosquitoTypes, freeFlightMosquitoType] : selectableMosquitoTypes;
    const setupLocked = Boolean(experiment && experiment.status !== "draft");
    const missingConditions = experiment && (experiment.lightConditions == null || experiment.co2Presence == null || experiment.odourLurePresence == null || experiment.bloodFeeding == null);
    renderFrame(`<form id="overview-form" class="panel form-panel">
      ${setupLocked ? `<div class="button-row"><button class="button button-secondary" type="button" data-action="cancel-setup">Back to results</button></div>` : ""}
      <section>
        <h2>Experiment overview</h2>
        <p class="muted">The experiment ID is generated automatically and does not change if you edit the title.</p>
        ${setupLocked ? `<p class="notice">Experiment type and cage type cannot be changed after an experiment starts.</p>` : ""}
        ${missingConditions ? `<p class="notice">Some conditions were not recorded for this experiment. Review the selected defaults before saving.</p>` : ""}
        <div class="form-grid">
          ${textField("Title (optional)", "title", experiment?.title ?? "", "text", 'maxlength="100"')}
          ${textField("Date", "date", experiment?.date ?? localDate(), "date", "required")}
          ${textField("Start time", "startTime", experiment?.startTime ?? localTime(), "time", "required")}
          <div class="field-stack">
            ${conditionField("Experiment Type", "experimentType", [["cage-based", "Cage Based"], ["free-flight", "Free Flight"]], selectedType)}
            ${textField("Operator initials", "operator", experiment?.operator ?? "", "text", 'maxlength="20"')}
          </div>
          ${selectField("Chamber", "chamber", ["Left", "Right"], experiment?.chamber ?? "Left", true)}
          ${selectField("Exposure", "exposure", exposureTypes, experiment?.exposure ?? "", true)}
          ${textField("Concentration (mg)", "concentration", experiment?.concentration ?? "", "number", 'min="0" step="any"')}
          <div id="cage-type-field">${selectField("Cage type", "cageType", ["single", "dual"], selectedCage, true, setupLocked ? "disabled" : "")}</div>
          <div id="free-flight-subject-field">${selectField("Mosquito type", "mosquitoType", freeFlightMosquitoTypes, freeFlightMosquitoType, true)}</div>
          ${selectField("Fan speed", "fanSpeed", ["Off", "Low", "Med", "High"], experiment?.fanSpeed ?? "Off", true)}
          ${selectField("Baffle", "baffle", ["None", "Mesh", "Solid"], experiment?.baffle ?? "None", true)}
          ${textField("Temperature (°C, 20–35)", "temperature", experiment?.temperature ?? "", "text", 'inputmode="decimal" pattern="[0-9]+([.][0-9]+)?"')}
          ${textField("Relative humidity (%, 40–100)", "humidity", experiment?.humidity ?? "", "text", 'inputmode="decimal" pattern="[0-9]+([.][0-9]+)?"')}
          ${conditionField("Light conditions", "lightConditions", [["Light", "Light"], ["Dark", "Dark"]], experiment?.lightConditions ?? "Light")}
          ${conditionField("CO₂ present?", "co2Presence", [["Present", "Yes"], ["Absent", "No"]], experiment?.co2Presence ?? "Absent")}
          ${conditionField("Odour lure present?", "odourLurePresence", [["Present", "Yes"], ["Absent", "No"]], experiment?.odourLurePresence ?? "Absent")}
          ${conditionField("Blood-feeding?", "bloodFeeding", [["Present", "Yes"], ["Absent", "No"]], experiment?.bloodFeeding ?? "Absent")}
        </div>
        <p class="muted">Sample times (minutes): ${escapeHtml((experiment ? sampleSchedule(experiment) : settings.sampleMinutes ?? DEFAULT_SAMPLE_MINUTES).join(", "))}</p>
        <label class="field"><span>Notes</span><textarea name="notes" rows="3" maxlength="2000">${escapeHtml(experiment?.notes ?? "")}</textarea></label>
      </section>
      <section id="cage-subject-section">
        <h2>Subjects by window</h2>
        <p class="muted">Choose one type for a single cage or a type for each side of a dual cage. Choose NONE when a cage or side is empty.</p>
        <div class="window-grid" id="subject-fields">${windowSubjectsHtml(selectedCage, setupSubjectDrafts)}</div>
      </section>
      <div class="button-row form-actions">
        <button class="button button-secondary" type="button" data-action="${setupLocked ? "cancel-setup" : "home"}">${setupLocked ? "Back to results" : "Cancel"}</button>
        ${experiment?.status === "draft" ? `<button class="button button-danger" type="button" data-action="abandon">Abandon experiment</button>` : ""}
        <button class="button button-primary" type="submit">${setupLocked ? "Save changes" : experiment ? "Save setup" : "Save and continue"}</button>
      </div>
    </form>`, setupLocked ? "Edit experiment overview" : experiment ? "Edit experiment setup" : "New experiment");
    if (setupLocked) {
        app.querySelectorAll('input[name="experimentType"]').forEach((input) => { input.disabled = true; });
    }
    updateSetupType(selectedType === "free-flight", setupLocked);
}
function updateSetupType(freeFlight, locked) {
    const cageField = app.querySelector("#cage-type-field");
    const cageSubjects = app.querySelector("#cage-subject-section");
    const freeField = app.querySelector("#free-flight-subject-field");
    if (!cageField || !cageSubjects || !freeField)
        throw new Error("The experiment type fields are missing.");
    cageField.hidden = freeFlight;
    cageSubjects.hidden = freeFlight;
    freeField.hidden = !freeFlight;
    const cageType = cageField.querySelector('select[name="cageType"]');
    const mosquitoType = freeField.querySelector('select[name="mosquitoType"]');
    if (!cageType || !mosquitoType)
        throw new Error("The experiment type selectors are missing.");
    cageType.disabled = freeFlight || locked;
    mosquitoType.disabled = !freeFlight;
    cageSubjects.querySelectorAll("select").forEach((select) => { select.disabled = freeFlight; });
}
function sidesFor(experiment) {
    return experiment.cageType === "single" ? ["single"] : ["left", "right"];
}
function subjectFor(experiment, windowNumber, side) {
    return experiment.windowSubjects[windowNumber][side];
}
function readingLabel(experiment, windowNumber, side) {
    const sideLabel = side === "single" ? "cage" : `${side} side`;
    return `Window ${windowNumber} · ${sideLabel} · ${subjectFor(experiment, windowNumber, side)}`;
}
function nextMinute(experiment) {
    const minute = sampleSchedule(experiment)[experiment.timepoints.length];
    if (minute === undefined)
        throw new Error("There are no remaining samples in this experiment.");
    return minute;
}
function totalSamples(experiment) {
    return sampleSchedule(experiment).length;
}
function formatClock(totalSeconds) {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const minutes = Math.floor(seconds / 60);
    return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
function renderEntry(experiment, message = "") {
    screen = "entry";
    currentId = experiment.id;
    if (experiment.status === "complete") {
        renderResults(experiment);
        return;
    }
    if (experiment.status === "draft") {
        renderFrame(`<section class="panel">
      <h2>Ready to begin?</h2>
      <p>First sample is at minute zero. The timer begins when you start. Your setup is saved locally.</p>
      <div class="button-row"><button class="button button-secondary" type="button" data-action="edit-setup" data-id="${escapeHtml(experiment.id)}">Edit setup</button>
      <button class="button button-danger" type="button" data-action="abandon">Abandon experiment</button>
      <button class="button button-primary" type="button" data-action="start">Start experiment</button></div>
    </section>`, "Experiment setup");
        return;
    }
    if (experiment.startedAt === null) {
        throw new Error("This experiment is marked in progress but has no start time.");
    }
    const minute = nextMinute(experiment);
    if (minute > experiment.durationMinutes) {
        throw new Error("The next sample is beyond the experiment duration.");
    }
    const elapsedSeconds = Math.floor(elapsedMs(experiment, experiment.startedAt) / 1000);
    const remaining = minute * 60 - elapsedSeconds;
    const ready = remaining <= 0;
    const sampleNumber = experiment.timepoints.length + 1;
    const readingFields = experiment.experimentType === "free-flight"
        ? `<section class="count-field"><label>Mosquitoes on the floor
        <input type="number" name="count_experiment_floor" min="0" step="1" inputmode="numeric" required
          value="${experiment.timepoints[experiment.timepoints.length - 1]?.counts[EXPERIMENT_COUNT_KEY]?.floor ?? ""}" />
      </label></section>`
        : WINDOWS.flatMap((windowNumber) => sidesFor(experiment).map((side) => {
            if (isEmptySide(experiment, windowNumber, side)) {
                return `<section class="count-field cage-empty" aria-label="${escapeHtml(readingLabel(experiment, windowNumber, side))}">
          <span class="count-window">Window ${windowNumber} · ${side === "single" ? "cage" : `${side} side`}</span>
          <span class="count-subject">${NONE_SUBJECT} · Empty cage</span>
          <p>Not applicable; no counts to enter.</p>
        </section>`;
            }
            const previousTimepoint = experiment.timepoints[experiment.timepoints.length - 1];
            const previousValue = previousTimepoint?.counts[countKey(windowNumber, side)];
            const subject = subjectFor(experiment, windowNumber, side);
            const floorValue = previousValue?.floor ?? null;
            const otherValue = previousValue?.other ?? null;
            return `<section class="count-field${windowNumber % 2 ? " window-odd" : ""}" aria-label="${escapeHtml(readingLabel(experiment, windowNumber, side))}">
        <span class="count-window">Window ${windowNumber} · ${side === "single" ? "cage" : `${side} side`}</span>
        <span class="count-subject">${escapeHtml(subject)}</span>
        <label>Upper cage
          <input type="number" name="count_${windowNumber}_${side}_other" min="0" step="1" inputmode="numeric"
            aria-label="Upper cage, ${escapeHtml(readingLabel(experiment, windowNumber, side))}" ${otherValue === null ? "" : `value="${otherValue}"`} />
        </label>
        <label>Floor
          <input type="number" name="count_${windowNumber}_${side}_floor" min="0" step="1" inputmode="numeric"
            aria-label="Floor, ${escapeHtml(readingLabel(experiment, windowNumber, side))}" ${floorValue === null ? "" : `value="${floorValue}"`} />
        </label>
      </section>`;
        })).join("");
    const content = `${message ? `<p class="notice" role="status">${escapeHtml(message)}</p>` : ""}
    <section class="timer-panel" aria-label="Experiment timer">
      <div><p class="timer-label">Elapsed time</p><strong id="elapsed-time">${formatClock(elapsedSeconds)}</strong></div>
      <div><p class="timer-label">Next sample in</p><strong id="countdown">${ready ? "Ready" : formatClock(remaining)}</strong></div>
      <div><p class="timer-label">Sample</p><strong>${sampleNumber} / ${totalSamples(experiment)}</strong></div>
    </section>
    <section class="panel sample-panel">
      <div class="sample-heading"><div><p class="eyebrow">SCHEDULED AT ${minute} MIN</p><h2>${ready ? "Enter the counts" : "Waiting for sample time"}</h2></div>
      <span class="sample-chip">${experiment.experimentType === "free-flight" ? "Free Flight" : `${experiment.cageType} cage`}</span></div>
      ${ready ? `<p class="muted">${experiment.experimentType === "free-flight" ? "Enter the number of mosquitoes on the floor. The previous sample's value is prefilled; change it to the new observation." : "For each occupied cage or cage side, enter the number on the floor, the number in the upper cage, or both. At least one count is required. Empty cages marked NONE are skipped. Prefilled values are from the previous sample; change them to the new observation."}</p>
        <form id="sample-form"><div class="count-grid">${readingFields}</div>
          <div class="form-actions"><button class="button button-primary button-large" type="submit">Save sample ${sampleNumber}</button></div>
        </form>` : `<div class="waiting-box"><p>Keep this page open for the next sample. It will become available at minute ${minute}.</p></div>`}
    </section>
    <div class="button-row"><button class="button button-secondary" type="button" data-action="home">Return to list</button>
      ${experiment.timepoints.length ? `<button class="button button-secondary" type="button" data-action="review-samples">Review saved samples</button>` : ""}
      <button class="button button-danger" type="button" data-action="abandon">Abandon experiment</button></div>`;
    renderFrame(content, experiment.title || "Experiment in progress");
    if (sampleDraft?.experimentId === experiment.id && sampleDraft.minute === minute) {
        for (const [name, value] of Object.entries(sampleDraft.values)) {
            const input = app.querySelector(`#sample-form input[name="${name}"]`);
            if (input)
                input.value = value;
        }
    }
    updateClock();
    if (ready && document.hasFocus()) {
        app.querySelector("#sample-form input")?.focus({ preventScroll: true });
    }
    clockId = window.setInterval(updateClock, 1000);
}
function updateClock() {
    if ((screen !== "entry" && screen !== "results" && screen !== "charts") || !currentId)
        return;
    const experiment = experiments.find((item) => item.id === currentId);
    if (!experiment?.startedAt || experiment.status !== "in-progress")
        return;
    // Deriving elapsed time from the start timestamp avoids timer drift when tabs sleep.
    const elapsedSeconds = Math.floor(elapsedMs(experiment, experiment.startedAt) / 1000);
    const minute = nextMinute(experiment);
    const remaining = minute * 60 - elapsedSeconds;
    const elapsedElement = document.querySelector("#elapsed-time");
    const countdownElement = document.querySelector("#countdown");
    if (elapsedElement)
        elapsedElement.textContent = formatClock(elapsedSeconds);
    if (countdownElement)
        countdownElement.textContent = remaining <= 0 ? "Ready" : formatClock(remaining);
    if (screen === "entry" && remaining <= 0 && !document.querySelector("#sample-form")) {
        renderEntry(experiment);
    }
}
function renderFreeFlightResults(experiment, message = "") {
    screen = "results";
    currentId = experiment.id;
    const total = experiment.totalsPerSide[EXPERIMENT_COUNT_KEY] ?? null;
    const bloodFed = experiment.bloodFedCounts?.[EXPERIMENT_COUNT_KEY];
    const followUp = experiment.followUpCounts?.[EXPERIMENT_COUNT_KEY];
    const followUpFields = ["kd60", "dead24h", "alive24h"].map((name) => `<td><input type="number" name="followup_${name}_experiment" min="0"${total === null ? "" : ` max="${total}"`} step="1" inputmode="numeric" value="${followUp?.[name] ?? ""}" aria-label="${name === "dead24h" ? "24h dead" : name === "alive24h" ? "24h alive" : "kd60"}"${name === "kd60" ? "" : ` data-followup-peer="followup_${name === "dead24h" ? "alive24h" : "dead24h"}_experiment"`}${total === null && !followUp ? " disabled" : ""} /></td>`).join("");
    const rows = experiment.timepoints.map((timepoint, index) => `<tr><th scope="row">${timepoint.minute} min</th><td><input type="number" name="result_floor_${index}_experiment" min="0" step="1" inputmode="numeric" required
      value="${timepoint.counts[EXPERIMENT_COUNT_KEY]?.floor ?? ""}" aria-label="Floor count, minute ${timepoint.minute}" /></td></tr>`).join("");
    const timer = experiment.status === "in-progress" ? `<section class="timer-panel" aria-label="Experiment timer">
      <div><p class="timer-label">Elapsed time</p><strong id="elapsed-time"></strong></div>
      <div><p class="timer-label">Next sample in</p><strong id="countdown"></strong></div>
      <div><p class="timer-label">Sample</p><strong>${experiment.timepoints.length + 1} / ${totalSamples(experiment)}</strong></div>
    </section><p class="notice">The experiment timer continues while you edit. Save your changes to return to the current sample.</p>` : "";
    renderFrame(`${message ? `<p class="notice" role="status">${escapeHtml(message)}</p>` : ""}${timer}<section class="panel">
      <div class="results-meta">
        <p><strong>Date:</strong> ${escapeHtml(formatDate(experiment.date))}</p>
        <p><strong>Experiment type:</strong> Free Flight</p>
        <p><strong>Mosquito type:</strong> ${escapeHtml(experiment.mosquitoType)}</p>
        <p><strong>Exposure:</strong> ${escapeHtml(experiment.exposure)}</p>
        <p><strong>Light conditions:</strong> ${escapeHtml(experiment.lightConditions ?? "Not recorded")}</p>
        <p><strong>CO₂:</strong> ${escapeHtml(experiment.co2Presence ?? "Not recorded")}</p>
        <p><strong>Odour lure:</strong> ${escapeHtml(experiment.odourLurePresence ?? "Not recorded")}</p>
        <p><strong>Blood-feeding:</strong> ${escapeHtml(experiment.bloodFeeding ?? "Not recorded")}</p>
        <p><strong>Sample times (minutes):</strong> ${escapeHtml(sampleSchedule(experiment).join(", "))}</p>
        <p><strong>Status:</strong> ${escapeHtml(experiment.status)}</p>
        <p class="identifier"><strong>Experiment ID:</strong> ${escapeHtml(experiment.id)}</p>
      </div>
      <div class="button-row"><button class="button button-secondary" type="button" data-action="edit-overview" data-id="${escapeHtml(experiment.id)}">Edit overview</button>
        <button class="button button-secondary" type="button" data-action="view-charts">View Results Charts</button></div>
      <div class="button-row results-export-actions"><button class="button button-secondary" type="button" data-action="csv" data-id="${escapeHtml(experiment.id)}">Export CSV</button>
        <button class="button button-secondary" type="button" data-action="backup">Download backup</button></div>
      <form id="results-form">
        ${experiment.status === "complete" ? `<section aria-labelledby="totals-heading"><h2 id="totals-heading">Total mosquitoes</h2>
          <p class="muted">Enter the total for the whole experiment. Each recorded floor count must be no greater than this total.${experiment.bloodFeeding === "Present" ? " Enter the total to enable the optional blood-fed count." : ""}</p>
          <div class="table-scroll"><table class="totals-table"><thead><tr><th scope="col">Total mosquitoes</th>${experiment.bloodFeeding === "Present" ? '<th scope="col">Blood-fed mosquitoes</th>' : ""}</tr></thead><tbody><tr>
            <td><input type="number" name="total_experiment" data-total-side="experiment" min="0" step="1" inputmode="numeric" value="${total ?? ""}" aria-label="Total mosquitoes" /></td>
            ${experiment.bloodFeeding === "Present" ? `<td><input type="number" name="bloodfed_experiment" min="0"${total === null ? "" : ` max="${total}"`} step="1" inputmode="numeric" value="${bloodFed ?? ""}" aria-label="Blood-fed mosquitoes"${total === null && bloodFed === undefined ? " disabled" : ""} /></td>` : ""}
          </tr></tbody></table></div></section>
          <section aria-labelledby="followup-heading"><h2 id="followup-heading">Knockdown and 24-hour counts</h2>
            <p class="muted">Optional counts for the whole experiment. Enter a total first. Enter either 24-hour count and the other is calculated from the total; check both if the total changes.</p>
            <div class="table-scroll"><table><thead><tr><th scope="col">Total</th><th scope="col">kd60</th><th scope="col">24h dead</th><th scope="col">24h alive</th></tr></thead>
              <tbody><tr><th scope="row" data-total-label="experiment">${total === null ? "" : `Total: ${total}`}</th>${followUpFields}</tr></tbody></table></div></section>` : ""}
        <h2>Floor counts</h2><p class="muted">Enter the number of mosquitoes on the floor at each timepoint.</p>
        <div class="table-scroll"><table class="totals-table"><thead><tr><th scope="col">Timepoint</th><th scope="col">Floor count</th></tr></thead><tbody>${rows}</tbody></table></div>
        ${experiment.timepoints.length ? `<div class="form-actions"><button class="button button-primary" type="submit">${experiment.status === "complete" ? "Save results" : "Save edited counts"}</button></div>` : `<p>No samples have been saved.</p>`}
      </form><div class="button-row">${experiment.status === "in-progress"
        ? `<button class="button button-secondary" type="button" data-action="resume-entry">Return to current sample</button>`
        : `<button class="button button-secondary" type="button" data-action="home">Back to experiments</button>`}</div></section>`, experiment.title || "Experiment results");
    if (experiment.status === "in-progress") {
        updateClock();
        clockId = window.setInterval(updateClock, 1000);
    }
}
function renderResults(experiment, message = "") {
    if (experiment.experimentType === "free-flight") {
        renderFreeFlightResults(experiment, message);
        return;
    }
    const cageExperiment = experiment;
    screen = "results";
    currentId = experiment.id;
    const columns = WINDOWS.flatMap((windowNumber) => sidesFor(experiment).map((side) => `<th scope="col"${windowNumber % 2 ? ' class="window-odd"' : ""}>${escapeHtml(readingLabel(experiment, windowNumber, side))} · floor</th>
       <th scope="col"${windowNumber % 2 ? ' class="window-odd"' : ""}>${escapeHtml(readingLabel(experiment, windowNumber, side))} · upper cage</th>`)).join("");
    function readingInput(timepoint, index, windowNumber, side, region) {
        const entered = enteredCount(timepoint, windowNumber, side, region);
        const inferred = entered === null ? resolvedCount(cageExperiment, timepoint, windowNumber, side, region) : null;
        const label = readingLabel(cageExperiment, windowNumber, side);
        return `<input type="number" name="result_${region}_${index}_${windowNumber}_${side}" min="0" step="1" inputmode="numeric"
      value="${entered === null ? "" : escapeHtml(entered)}" aria-label="${region === "floor" ? "Floor" : "Upper cage"}, minute ${timepoint.minute}, ${escapeHtml(label)}" />
      ${inferred === null ? "" : `<small class="inferred-count">Inferred from total: ${inferred}</small>`}`;
    }
    const rows = experiment.timepoints.map((timepoint, index) => {
        const inputs = WINDOWS.flatMap((windowNumber) => sidesFor(experiment).map((side) => {
            if (isEmptySide(experiment, windowNumber, side)) {
                return `<td class="cage-empty" colspan="2">Not applicable · empty cage</td>`;
            }
            return `<td${windowNumber % 2 ? ' class="window-odd"' : ""}>${readingInput(timepoint, index, windowNumber, side, "floor")}</td>
          <td${windowNumber % 2 ? ' class="window-odd"' : ""}>${readingInput(timepoint, index, windowNumber, side, "other")}</td>`;
        })).join("");
        return `<tr><th scope="row">${timepoint.minute} min</th>${inputs}</tr>`;
    }).join("");
    const totalRows = WINDOWS.flatMap((windowNumber) => sidesFor(experiment).map((side) => {
        const label = readingLabel(experiment, windowNumber, side);
        if (isEmptySide(experiment, windowNumber, side)) {
            return `<tr><th scope="row">${escapeHtml(label)}</th><td class="cage-empty"${experiment.bloodFeeding === "Present" ? ' colspan="2"' : ""}>Not applicable</td></tr>`;
        }
        const total = sideTotal(experiment, windowNumber, side);
        const savedBloodFed = experiment.bloodFedCounts?.[countKey(windowNumber, side)];
        const bloodFedInput = experiment.bloodFeeding === "Present"
            ? `<td><input type="number" name="bloodfed_${windowNumber}_${side}" min="0"${total === null ? "" : ` max="${total}"`} step="1" inputmode="numeric"
          value="${savedBloodFed ?? ""}" aria-label="Blood-fed mosquitoes, ${escapeHtml(label)}"${total === null && savedBloodFed === undefined ? " disabled" : ""} /></td>`
            : "";
        return `<tr${windowNumber % 2 ? ' class="window-odd"' : ""}><th scope="row">${escapeHtml(label)}</th><td><input type="number" name="total_${windowNumber}_${side}" data-total-side="${windowNumber}_${side}" min="0" step="1" inputmode="numeric"
      value="${total === null ? "" : total}" aria-label="Total mosquitoes, ${escapeHtml(label)}" /></td>${bloodFedInput}</tr>`;
    })).join("");
    const followUpRows = WINDOWS.flatMap((windowNumber) => sidesFor(experiment).map((side) => {
        const label = readingLabel(experiment, windowNumber, side);
        if (isEmptySide(experiment, windowNumber, side)) {
            return `<tr><th scope="row">${escapeHtml(label)}</th><td class="cage-empty" colspan="3">Not applicable</td></tr>`;
        }
        const saved = experiment.followUpCounts?.[countKey(windowNumber, side)];
        const total = sideTotal(experiment, windowNumber, side);
        const fields = ["kd60", "dead24h", "alive24h"].map((name) => `<td><input type="number" name="followup_${name}_${windowNumber}_${side}" min="0"${total === null ? "" : ` max="${total}"`} step="1" inputmode="numeric" value="${saved?.[name] ?? ""}" aria-label="${name === "dead24h" ? "24h dead" : name === "alive24h" ? "24h alive" : "kd60"}, ${escapeHtml(label)}"${name === "kd60" ? "" : ` data-followup-peer="followup_${name === "dead24h" ? "alive24h" : "dead24h"}_${windowNumber}_${side}"`}${total === null ? " disabled" : ""} /></td>`).join("");
        return `<tr${windowNumber % 2 ? ' class="window-odd"' : ""}><th scope="row">${escapeHtml(label)}<br><span class="muted" data-total-label="${windowNumber}_${side}">${total === null ? "" : `Total: ${total}`}</span></th>${fields}</tr>`;
    })).join("");
    const timer = experiment.status === "in-progress" ? `<section class="timer-panel" aria-label="Experiment timer">
      <div><p class="timer-label">Elapsed time</p><strong id="elapsed-time"></strong></div>
      <div><p class="timer-label">Next sample in</p><strong id="countdown"></strong></div>
      <div><p class="timer-label">Sample</p><strong>${experiment.timepoints.length + 1} / ${totalSamples(experiment)}</strong></div>
    </section>
    <p class="notice">The experiment timer continues while you edit. Save your changes to return to the current sample.</p>` : "";
    renderFrame(`${message ? `<p class="notice" role="status">${escapeHtml(message)}</p>` : ""}${timer}<section class="panel">
      <div class="results-meta">
        <p><strong>Date:</strong> ${escapeHtml(formatDate(experiment.date))}</p>
        <p><strong>Exposure:</strong> ${escapeHtml(experiment.exposure)}</p>
        <p><strong>Light conditions:</strong> ${escapeHtml(experiment.lightConditions ?? "Not recorded")}</p>
        <p><strong>CO₂:</strong> ${escapeHtml(experiment.co2Presence ?? "Not recorded")}</p>
        <p><strong>Odour lure:</strong> ${escapeHtml(experiment.odourLurePresence ?? "Not recorded")}</p>
        <p><strong>Blood-feeding:</strong> ${escapeHtml(experiment.bloodFeeding ?? "Not recorded")}</p>
        <p><strong>Sample times (minutes):</strong> ${escapeHtml(sampleSchedule(experiment).join(", "))}</p>
        <p><strong>Status:</strong> ${escapeHtml(experiment.status)}</p>
        <p class="identifier"><strong>Experiment ID:</strong> ${escapeHtml(experiment.id)}</p>
      </div>
      <div class="button-row"><button class="button button-secondary" type="button" data-action="edit-overview" data-id="${escapeHtml(experiment.id)}">Edit overview</button>
        <button class="button button-secondary" type="button" data-action="view-charts">View Results Charts</button></div>
      <div class="button-row results-export-actions">
        <button class="button button-secondary" type="button" data-action="csv" data-id="${escapeHtml(experiment.id)}">Export CSV</button>
        <button class="button button-secondary" type="button" data-action="backup">Download backup</button></div>
      <form id="results-form">
        ${experiment.status === "complete" ? `<section aria-labelledby="totals-heading">
          <h2 id="totals-heading">Actual mosquitoes per cage or side</h2>
          <p class="muted">Enter the total recovered after the experiment for each occupied cage or side. Empty cages marked NONE are not applicable. When one sample count is missing, it is inferred as the total minus the entered count. If both counts are entered, they must add up to the total.</p>
          ${experiment.bloodFeeding === "Present" ? `<p class="muted">Enter a total to enable the blood-fed count for that cage or side. The count must be a whole number between zero and that total. Counts can be saved later; save results before exporting.</p>` : ""}
          <div class="table-scroll"><table${experiment.bloodFeeding === "Present" ? ' class="totals-table"' : ""}><thead><tr><th scope="col">Window and cage/side</th><th scope="col">Total mosquitoes</th>${experiment.bloodFeeding === "Present" ? '<th scope="col">Blood-fed mosquitoes</th>' : ""}</tr></thead><tbody>${totalRows}</tbody></table></div>
        </section>` : ""}
        ${experiment.status === "complete" ? `<section aria-labelledby="followup-heading">
          <h2 id="followup-heading">Knockdown and 24-hour counts</h2>
          <p class="muted">Optional counts per occupied cage/side. Empty cages marked NONE are not applicable. Enter a total above to enable kd60 and 24-hour counts. Enter either 24-hour count and the other is calculated from the current total. Clearing either count clears both. If you change a total, check and update the 24-hour counts. Save results before exporting.</p>
          <div class="table-scroll"><table><thead><tr><th scope="col">Window and cage/side</th><th scope="col">kd60</th><th scope="col">24h dead</th><th scope="col">24h alive</th></tr></thead><tbody>${followUpRows}</tbody></table></div>
        </section>` : ""}
        <h2>Floor and Upper Cage Counts</h2>
        <p class="muted">Enter at least one count for every occupied cage or cage side at each timepoint. Empty cages marked NONE are skipped. Leave a value blank if it was not directly counted; it will be inferred only when an actual total is available.</p>
        <div class="table-scroll"><table><thead><tr><th scope="col">Timepoint</th>${columns}</tr></thead><tbody>${rows}</tbody></table></div>
        ${experiment.timepoints.length ? `<div class="form-actions"><button class="button button-primary" type="submit">${experiment.status === "complete" ? "Save results" : "Save edited counts"}</button></div>` : `<p>No samples have been saved.</p>`}
      </form>
      <div class="button-row">${experiment.status === "in-progress"
        ? `<button class="button button-secondary" type="button" data-action="resume-entry">Return to current sample</button>`
        : `<button class="button button-secondary" type="button" data-action="home">Back to experiments</button>`}</div>
    </section>`, experiment.title || "Experiment results");
    if (experiment.status === "in-progress") {
        updateClock();
        clockId = window.setInterval(updateClock, 1000);
    }
}
function renderCharts(experiment) {
    screen = "charts";
    currentId = experiment.id;
    const chartsReady = experiment.status === "complete" && hasAllTotals(experiment);
    const mosquitoTypes = chartsReady && experiment.timepoints.length ? getChartTypes(experiment) : [];
    const followUpChart = experiment.status === "complete" && experiment.experimentType !== "free-flight" ? followUpChartData(experiment) : null;
    const timer = experiment.status === "in-progress" ? `<section class="timer-panel" aria-label="Experiment timer">
      <div><p class="timer-label">Elapsed time</p><strong id="elapsed-time"></strong></div>
      <div><p class="timer-label">Next sample in</p><strong id="countdown"></strong></div>
      <div><p class="timer-label">Sample</p><strong>${experiment.timepoints.length + 1} / ${totalSamples(experiment)}</strong></div>
    </section>` : "";
    renderFrame(`${timer}<section class="panel">
      <div class="button-row"><button class="button button-secondary" type="button" data-action="back-to-results">Back to results</button></div>
      ${!chartsReady || !experiment.timepoints.length ? `<p class="muted">Charts will be available after the experiment is complete and ${experiment.experimentType === "free-flight" ? "the total has been entered" : "totals have been entered for every occupied cage or side"}.</p>` : ""}
      ${chartsReady && experiment.timepoints.length ? `<section class="chart-section" aria-labelledby="chart-heading">
        <h2 id="chart-heading">Counts over time</h2>
        <p class="muted">${experiment.experimentType === "free-flight" ? "The chart shows floor counts for the whole experiment." : "Charts include floor and other-parts counts for occupied cages or sides only."}</p>
        <div class="chart-controls">
          <label><input id="chart-smooth" type="checkbox" ${chartSmooth ? "checked" : ""} /> Smooth lines (LOESS)</label>
          ${experiment.experimentType === "free-flight" ? "" : `<label><input id="chart-averages" type="checkbox" ${chartAverages ? "checked" : ""} /> Show type averages and min–max range</label>`}
        </div>
        <p class="muted chart-note">${experiment.experimentType === "free-flight" ? "Blue circles show floor counts." : "Blue circles show floor counts; orange squares show other parts. Each panel represents one mosquito type, and dash patterns identify windows and sides. Type averages use a solid line for the floor and a dashed line for other parts. Smoothed averages and ranges use the smoothed individual lines."} LOESS estimates can extend beyond the possible count range. Swipe sideways to see the full chart on a narrow screen.</p>
        ${mosquitoTypes.map((mosquitoType, index) => `<section class="strain-chart" aria-labelledby="chart-label-${index}">
          <h3 id="chart-label-${index}">${escapeHtml(chartTitle(experiment, mosquitoType))}</h3>
          <div class="chart-scroll"><canvas id="results-chart-${index}" role="img" aria-label="${escapeHtml(mosquitoType)}: ${experiment.experimentType === "free-flight" ? "mosquito counts on the floor over time" : "mosquito counts on the floor and in other parts of the cage over time"}. Floor counts are also shown in the results table."></canvas></div>
          <button class="button button-secondary chart-download" type="button" data-action="chart-png" data-index="${index}">Save ${escapeHtml(mosquitoType)} chart as PNG</button>
        </section>`).join("")}
      </section>` : ""}
      ${followUpChart ? `<section class="chart-section" aria-labelledby="followup-chart-heading">
        <h2 id="followup-chart-heading">Knockdown and 24-hour mortality</h2>
        ${!followUpChart.ready ? `<p class="muted">Save totals, kd60 and 24-hour counts for every occupied cage or side to generate this chart. Empty cages and cages or sides with a total of zero are excluded.</p>`
        : !followUpChart.strains.length ? `<p class="muted">Percentages cannot be calculated when all cage or side totals are zero.</p>`
            : `<p class="muted">Bars show the mean percentage per strain; points show individual cage or side percentages. Save results to update the chart.${followUpChart.zeroTotalCount ? " Cages or sides with a total of zero are excluded." : ""}</p>
            <div class="chart-scroll"><canvas id="followup-chart" role="img" aria-label="Mean kd60 and 24-hour mortality percentages by strain, with individual cage or side values. Individual values are listed below."></canvas></div>
            <button class="button button-secondary chart-download" type="button" data-action="followup-chart-png">Save follow-up chart as PNG</button>
            <details><summary>View individual percentages</summary>
              <div class="table-scroll"><table><thead><tr><th scope="col">Strain</th><th scope="col">Window and cage/side</th><th scope="col">kd60</th><th scope="col">24h mortality</th></tr></thead><tbody>${followUpChart.strains.flatMap((strain) => strain.kd60.map((point, index) => `<tr><th scope="row">${escapeHtml(strain.mosquitoType)}</th><td>${escapeHtml(point.label)}</td><td>${point.percentage.toFixed(1)}%</td><td>${strain.mortality[index].percentage.toFixed(1)}%</td></tr>`)).join("")}</tbody></table></div>
            </details>`}
      </section>` : ""}
      <div class="button-row chart-back-bottom"><button class="button button-secondary" type="button" data-action="back-to-results">Back to results</button></div>
    </section>`, "Results charts");
    if (chartsReady && experiment.timepoints.length)
        renderChart(experiment);
    if (followUpChart?.ready && followUpChart.strains.length) {
        const canvas = app.querySelector("#followup-chart");
        if (!canvas)
            throw new Error("The follow-up chart is missing.");
        drawFollowUpChart(canvas, experiment);
    }
    if (experiment.status === "in-progress") {
        updateClock();
        clockId = window.setInterval(updateClock, 1000);
    }
}
function getChartTypes(experiment) {
    if (experiment.experimentType === "free-flight")
        return [experiment.mosquitoType];
    return chartData(experiment, false).summaries.map((summary) => summary.mosquitoType);
}
function renderChart(experiment) {
    for (const [index, mosquitoType] of getChartTypes(experiment).entries()) {
        const canvas = app.querySelector(`#results-chart-${index}`);
        if (!canvas)
            throw new Error(`The chart for "${mosquitoType}" is missing.`);
        drawChart(canvas, experiment, { smooth: chartSmooth, showAverages: chartAverages, mosquitoType });
    }
}
async function downloadBlob(filename, blob) {
    const nativeBridge = window.PGDataEntryNative;
    if (nativeBridge) {
        const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                if (typeof reader.result === "string")
                    resolve(reader.result);
                else
                    reject(new Error("The file could not be prepared for saving."));
            };
            reader.onerror = () => reject(reader.error ?? new Error("The file could not be prepared for saving."));
            reader.readAsDataURL(blob);
        });
        const separator = dataUrl.indexOf(",");
        if (separator < 0)
            throw new Error("The file could not be prepared for saving.");
        nativeBridge.saveFile(filename, blob.type || "application/octet-stream", dataUrl.slice(separator + 1));
        return;
    }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function downloadChart(indexText) {
    if (!indexText || !/^\d+$/.test(indexText))
        throw new Error("The chart to save could not be identified.");
    const index = Number(indexText);
    const experiment = getExperiment();
    const mosquitoType = getChartTypes(experiment)[index];
    if (mosquitoType === undefined)
        throw new Error("The chart to save could not be found.");
    const canvas = app.querySelector(`#results-chart-${index}`);
    if (!canvas)
        throw new Error("There is no chart to save.");
    await downloadCanvas(canvas, chartFilename(experiment, mosquitoType));
}
async function downloadCanvas(canvas, filename) {
    const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((result) => {
            if (result)
                resolve(result);
            else
                reject(new Error("The browser could not create the PNG image."));
        }, "image/png");
    });
    await downloadBlob(filename, blob);
}
function renderSettings() {
    screen = "settings";
    renderFrame(`<form id="settings-form" class="panel form-panel">
      <h2>Editable lists</h2>
      <p class="muted">Enter one option per line. Existing experiments keep the values they were recorded with.</p>
      <div class="form-grid list-grid">
        <label class="field"><span>Exposure types</span><textarea name="exposureTypes" rows="10" required>${escapeHtml(settings.exposureTypes.join("\n"))}</textarea></label>
        <label class="field"><span>Mosquito types</span><textarea name="mosquitoTypes" rows="10" required>${escapeHtml(settings.mosquitoTypes.join("\n"))}</textarea><small>NONE is built in and does not need to be listed.</small></label>
        <label class="field"><span>Sample times (minutes)</span><textarea name="sampleMinutes" rows="10" required>${escapeHtml((settings.sampleMinutes ?? DEFAULT_SAMPLE_MINUTES).join("\n"))}</textarea><small>One whole-minute time per line, starting at 0 and increasing. Changes apply to new experiments only.</small></label>
      </div>
      <div class="button-row form-actions">
        <button class="button button-secondary" type="button" data-action="home">Cancel</button>
        <button class="button button-primary" type="submit">Save lists</button>
      </div>
    </form>`, "Lists");
}
function readFormNumber(formData, name, label, optional = false) {
    const raw = String(formData.get(name) ?? "").trim();
    if (raw === "" && optional)
        return null;
    const value = Number(raw);
    if (!Number.isFinite(value))
        throw new Error(`${label} must be a number.`);
    return value;
}
function readCountValue(formData, name, label) {
    const value = readFormNumber(formData, name, label, true);
    if (value !== null && (!Number.isInteger(value) || value < 0)) {
        throw new Error(`${label} must be a non-negative whole number.`);
    }
    return value;
}
function readReadingCounts(formData, floorField, otherField, label) {
    const floor = readCountValue(formData, floorField, `${label} floor count`);
    const other = readCountValue(formData, otherField, `${label} upper-cage count`);
    if (floor === null && other === null) {
        throw new Error(`${label}: enter a floor count, an upper-cage count, or both.`);
    }
    return { floor, other };
}
function validateCountsAgainstTotal(counts, total, label, minute) {
    if (counts.floor !== null && counts.floor > total) {
        throw new Error(`${label}, minute ${minute}: the floor count cannot exceed the total of ${total}.`);
    }
    if (counts.other !== null && counts.other > total) {
        throw new Error(`${label}, minute ${minute}: the upper-cage count cannot exceed the total of ${total}.`);
    }
    if (counts.floor !== null && counts.other !== null && counts.floor + counts.other !== total) {
        throw new Error(`${label}, minute ${minute}: floor and upper-cage counts must add up to the total of ${total}.`);
    }
}
function readChoice(value, choices, label) {
    if (!choices.includes(value))
        throw new Error(`Choose a valid ${label}.`);
    return value;
}
function collectSubjects(formData, cageType) {
    const subjects = emptyWindowSubjects();
    for (const windowNumber of WINDOWS) {
        if (cageType === "single") {
            subjects[windowNumber].single = String(formData.get(`subject_${windowNumber}_single`) ?? "");
            if (subjects[windowNumber].single !== NONE_SUBJECT && !settings.mosquitoTypes.includes(subjects[windowNumber].single)) {
                throw new Error(`Choose a mosquito type for window ${windowNumber}.`);
            }
        }
        else {
            for (const side of ["left", "right"]) {
                subjects[windowNumber][side] = String(formData.get(`subject_${windowNumber}_${side}`) ?? "");
                if (subjects[windowNumber][side] !== NONE_SUBJECT && !settings.mosquitoTypes.includes(subjects[windowNumber][side])) {
                    throw new Error(`Choose a mosquito type for the ${side} side of window ${windowNumber}.`);
                }
            }
        }
    }
    return subjects;
}
function captureSubjectDrafts(form) {
    const data = new FormData(form);
    for (const windowNumber of WINDOWS) {
        const single = data.get(`subject_${windowNumber}_single`);
        const left = data.get(`subject_${windowNumber}_left`);
        const right = data.get(`subject_${windowNumber}_right`);
        if (single !== null)
            setupSubjectDrafts[windowNumber].single = String(single);
        if (left !== null)
            setupSubjectDrafts[windowNumber].left = String(left);
        if (right !== null)
            setupSubjectDrafts[windowNumber].right = String(right);
    }
}
function refreshSubjectFields(cageType) {
    const fields = document.querySelector("#subject-fields");
    if (fields) {
        fields.innerHTML = windowSubjectsHtml(cageType, setupSubjectDrafts);
    }
}
async function saveSetup(form) {
    if (!form.reportValidity())
        return;
    const data = new FormData(form);
    const temperature = readFormNumber(data, "temperature", "Temperature", true);
    const humidity = readFormNumber(data, "humidity", "Relative humidity", true);
    const existing = currentId ? experiments.find((item) => item.id === currentId) : undefined;
    if (temperature !== null && (temperature < 20 || temperature > 35)) {
        throw new Error("Temperature must be between 20 and 35 °C.");
    }
    if (humidity !== null && (humidity < 40 || humidity > 100)) {
        throw new Error("Relative humidity must be between 40% and 100%.");
    }
    const experimentType = readChoice(String(data.get("experimentType") ?? existing?.experimentType ?? "cage-based"), ["cage-based", "free-flight"], "experiment type");
    if (existing && existing.status !== "draft" && experimentType !== (existing.experimentType ?? "cage-based")) {
        throw new Error("Experiment type cannot be changed after the experiment starts.");
    }
    const existingCage = existing && existing.experimentType !== "free-flight" ? existing : undefined;
    const cageType = experimentType === "cage-based"
        ? readChoice(String(data.get("cageType") ?? existingCage?.cageType ?? ""), ["single", "dual"], "cage type")
        : undefined;
    if (existingCage && existingCage.status !== "draft" && cageType !== existingCage.cageType) {
        throw new Error("Cage type cannot be changed after readings have been recorded.");
    }
    const now = Date.now();
    const schedule = existing ? sampleSchedule(existing) : [...(settings.sampleMinutes ?? DEFAULT_SAMPLE_MINUTES)];
    if (!isSampleSchedule(schedule))
        throw new Error("The configured sample times are invalid. Check Config Lists.");
    const windowSubjects = cageType ? collectSubjects(data, cageType) : undefined;
    const sides = cageType === "single" ? ["single"] : ["left", "right"];
    if (windowSubjects && !WINDOWS.some((windowNumber) => sides.some((side) => windowSubjects[windowNumber][side] !== NONE_SUBJECT))) {
        throw new Error("Assign at least one mosquito type to an occupied cage or side.");
    }
    const mosquitoType = experimentType === "free-flight" ? String(data.get("mosquitoType") ?? "") : "";
    if (experimentType === "free-flight" && (mosquitoType === NONE_SUBJECT
        || (!settings.mosquitoTypes.includes(mosquitoType)
            && !(existing?.experimentType === "free-flight" && existing.mosquitoType === mosquitoType)))) {
        throw new Error("Choose a mosquito type for the free-flight experiment.");
    }
    const bloodFeeding = readChoice(String(data.get("bloodFeeding") ?? ""), ["Present", "Absent"], "blood-feeding option");
    if (bloodFeeding === "Present" && existing?.bloodFedCounts && windowSubjects) {
        for (const windowNumber of WINDOWS) {
            for (const side of sides) {
                if (windowSubjects[windowNumber][side] === NONE_SUBJECT
                    && existing.bloodFedCounts[countKey(windowNumber, side)] !== undefined) {
                    throw new Error(`Clear the saved blood-fed count for window ${windowNumber}, ${side} before marking it NONE.`);
                }
            }
        }
    }
    if (bloodFeeding === "Absent" && existing?.bloodFedCounts && Object.keys(existing.bloodFedCounts).length > 0
        && !window.confirm("Switching blood-feeding off will delete the saved blood-fed counts. Continue?"))
        return;
    const sameType = existing && (existing.experimentType ?? "cage-based") === experimentType;
    const details = {
        id: existing?.id ?? makeId(),
        title: String(data.get("title") ?? "").trim(),
        date: String(data.get("date") ?? ""),
        startTime: String(data.get("startTime") ?? ""),
        operator: String(data.get("operator") ?? "").trim(),
        chamber: readChoice(String(data.get("chamber") ?? ""), ["Left", "Right"], "chamber"),
        exposure: String(data.get("exposure") ?? ""),
        concentration: readFormNumber(data, "concentration", "Concentration", true),
        totalsPerSide: sameType && (experimentType === "free-flight" || existingCage?.cageType === cageType)
            ? existing.totalsPerSide : experimentType === "free-flight" ? { [EXPERIMENT_COUNT_KEY]: null } : emptySideTotals(cageType ?? "dual"),
        fanSpeed: readChoice(String(data.get("fanSpeed") ?? ""), ["Off", "Low", "Med", "High"], "fan speed"),
        baffle: readChoice(String(data.get("baffle") ?? ""), ["None", "Mesh", "Solid"], "baffle"),
        notes: String(data.get("notes") ?? "").trim(),
        temperature,
        humidity,
        lightConditions: readChoice(String(data.get("lightConditions") ?? ""), ["Light", "Dark"], "light conditions"),
        co2Presence: readChoice(String(data.get("co2Presence") ?? ""), ["Present", "Absent"], "CO₂ presence"),
        odourLurePresence: readChoice(String(data.get("odourLurePresence") ?? ""), ["Present", "Absent"], "odour lure presence"),
        bloodFeeding,
        intervalMinutes: existing ? existing.intervalMinutes : null,
        durationMinutes: schedule[schedule.length - 1],
        ...(existing && existing.sampleMinutes === undefined ? {} : { sampleMinutes: schedule }),
        timepoints: existing?.timepoints ?? [],
        ...(existing?.followUpCounts === undefined ? {} : { followUpCounts: existing.followUpCounts }),
        ...(bloodFeeding === "Present" && existing?.bloodFedCounts !== undefined ? { bloodFedCounts: existing.bloodFedCounts } : {}),
        status: existing?.status ?? "draft",
        startedAt: existing?.startedAt ?? null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
    };
    let experiment;
    if (experimentType === "free-flight") {
        experiment = { ...details, experimentType, mosquitoType };
    }
    else {
        if (!cageType || !windowSubjects)
            throw new Error("The cage setup is missing.");
        experiment = { ...details, experimentType, cageType, windowSubjects };
    }
    await saveExperiment(experiment);
    currentId = experiment.id;
    if (experiment.status === "draft")
        renderEntry(experiment);
    else
        renderResults(experiment);
}
async function startExperiment() {
    const experiment = getExperiment();
    if (experiment.status !== "draft")
        throw new Error("This experiment has already started.");
    const started = { ...experiment, status: "in-progress", startedAt: Date.now() };
    await saveExperiment(started);
    renderEntry(started);
}
async function abandonExperiment() {
    const experiment = getExperiment();
    if (experiment.status === "complete") {
        throw new Error("Completed experiments cannot be abandoned.");
    }
    const title = experiment.title.trim() || "Untitled experiment";
    const confirmed = window.confirm(`Abandon "${title}"? All data already saved for this experiment will be permanently deleted and cannot be recovered.`);
    if (!confirmed)
        return;
    await removeExperiment(experiment);
}
async function removeExperiment(experiment) {
    await deleteSavedExperiment(experiment.id);
    experiments = experiments.filter((item) => item.id !== experiment.id);
    if (sampleDraft?.experimentId === experiment.id)
        sampleDraft = null;
    if (currentId === experiment.id)
        currentId = null;
    renderHome();
}
function buildCountValues(formData, experiment) {
    if (experiment.experimentType === "free-flight") {
        const floor = readCountValue(formData, "count_experiment_floor", "Floor count");
        if (floor === null)
            throw new Error("Enter the number of mosquitoes on the floor.");
        return { [EXPERIMENT_COUNT_KEY]: { floor, other: null } };
    }
    const counts = {};
    for (const windowNumber of WINDOWS) {
        for (const side of sidesFor(experiment)) {
            if (isEmptySide(experiment, windowNumber, side)) {
                counts[countKey(windowNumber, side)] = { floor: null, other: null };
                continue;
            }
            const label = readingLabel(experiment, windowNumber, side);
            counts[countKey(windowNumber, side)] = readReadingCounts(formData, `count_${windowNumber}_${side}_floor`, `count_${windowNumber}_${side}_other`, label);
        }
    }
    return counts;
}
async function saveSample(form) {
    if (!form.reportValidity())
        return;
    const experiment = getExperiment();
    if (experiment.status !== "in-progress" || experiment.startedAt === null) {
        throw new Error("This experiment is not currently running.");
    }
    const minute = nextMinute(experiment);
    const elapsed = elapsedMs(experiment, experiment.startedAt);
    if (elapsed < minute * 60_000) {
        throw new Error(`The sample at minute ${minute} is not ready yet.`);
    }
    const counts = buildCountValues(new FormData(form), experiment);
    const timepoint = { minute, counts };
    const timepoints = [...experiment.timepoints, timepoint];
    const complete = timepoints.length === totalSamples(experiment);
    const updated = {
        ...experiment,
        timepoints,
        status: complete ? "complete" : "in-progress",
    };
    await saveExperiment(updated);
    if (sampleDraft?.experimentId === experiment.id)
        sampleDraft = null;
    if (complete)
        renderResults(updated);
    else {
        renderEntry(updated);
        app.querySelector(".sample-panel")?.scrollIntoView({ block: "start" });
    }
}
async function saveResults(form) {
    if (!form.reportValidity())
        return;
    const experiment = getExperiment();
    const data = new FormData(form);
    if (experiment.experimentType === "free-flight") {
        await saveFreeFlightResults(experiment, data);
        return;
    }
    const timepoints = experiment.timepoints.map((timepoint, index) => {
        const counts = {};
        for (const windowNumber of WINDOWS) {
            for (const side of sidesFor(experiment)) {
                if (isEmptySide(experiment, windowNumber, side)) {
                    counts[countKey(windowNumber, side)] = { floor: null, other: null };
                    continue;
                }
                const label = readingLabel(experiment, windowNumber, side);
                counts[countKey(windowNumber, side)] = readReadingCounts(data, `result_floor_${index}_${windowNumber}_${side}`, `result_other_${index}_${windowNumber}_${side}`, `${label}, minute ${timepoint.minute}`);
            }
        }
        return { ...timepoint, counts };
    });
    const totalsPerSide = { ...experiment.totalsPerSide };
    if (experiment.status === "complete") {
        for (const windowNumber of WINDOWS) {
            for (const side of sidesFor(experiment)) {
                if (isEmptySide(experiment, windowNumber, side)) {
                    totalsPerSide[countKey(windowNumber, side)] = null;
                    continue;
                }
                totalsPerSide[countKey(windowNumber, side)] = readCountValue(data, `total_${windowNumber}_${side}`, `Total for ${readingLabel(experiment, windowNumber, side)}`);
            }
        }
        for (const timepoint of timepoints) {
            for (const windowNumber of WINDOWS) {
                for (const side of sidesFor(experiment)) {
                    if (isEmptySide(experiment, windowNumber, side))
                        continue;
                    const total = totalsPerSide[countKey(windowNumber, side)];
                    if (total !== null) {
                        validateCountsAgainstTotal(timepoint.counts[countKey(windowNumber, side)], total, readingLabel(experiment, windowNumber, side), timepoint.minute);
                    }
                }
            }
        }
    }
    const followUpCounts = {};
    const bloodFedCounts = {};
    if (experiment.status === "complete") {
        for (const windowNumber of WINDOWS) {
            for (const side of sidesFor(experiment)) {
                if (isEmptySide(experiment, windowNumber, side))
                    continue;
                const label = readingLabel(experiment, windowNumber, side);
                const values = {
                    kd60: readFormNumber(data, `followup_kd60_${windowNumber}_${side}`, "kd60", true),
                    dead24h: readFormNumber(data, `followup_dead24h_${windowNumber}_${side}`, "24h dead", true),
                    alive24h: readFormNumber(data, `followup_alive24h_${windowNumber}_${side}`, "24h alive", true),
                };
                const total = totalsPerSide[countKey(windowNumber, side)];
                if (experiment.bloodFeeding === "Present") {
                    const bloodFed = readCountValue(data, `bloodfed_${windowNumber}_${side}`, `${label} blood-fed count`);
                    if (bloodFed !== null) {
                        if (total === null)
                            throw new Error(`${label}: enter the actual total before saving the blood-fed count.`);
                        if (!isBloodFedCount(bloodFed, total))
                            throw new Error(`${label}: the blood-fed count cannot exceed the total of ${total}.`);
                        bloodFedCounts[countKey(windowNumber, side)] = bloodFed;
                    }
                }
                if (total !== null) {
                    if (values.dead24h !== null && values.alive24h === null) {
                        values.alive24h = complementaryCount(values.dead24h, total);
                    }
                    else if (values.alive24h !== null && values.dead24h === null) {
                        values.dead24h = complementaryCount(values.alive24h, total);
                    }
                }
                if (values.kd60 !== null || values.dead24h !== null || values.alive24h !== null) {
                    if (total === null) {
                        throw new Error(`${label}: enter the actual total before saving follow-up counts.`);
                    }
                    if (!isFollowUpCounts(values, total)) {
                        throw new Error(`${label}: use whole counts from 0 to ${total}; 24h dead and alive must both be entered and add up to ${total}.`);
                    }
                    followUpCounts[countKey(windowNumber, side)] = values;
                }
            }
        }
    }
    const updated = experiment.status === "complete"
        ? { ...experiment, timepoints, totalsPerSide, followUpCounts,
            ...(experiment.bloodFeeding === "Present" ? { bloodFedCounts } : {}) }
        : { ...experiment, timepoints };
    await saveExperiment(updated);
    if (updated.status === "in-progress") {
        renderEntry(updated, "Changes to saved samples were saved.");
    }
    else {
        renderResults(updated, "Changes to results were saved.");
    }
}
async function saveFreeFlightResults(experiment, data) {
    const total = experiment.status === "complete"
        ? readCountValue(data, "total_experiment", "Total mosquitoes")
        : null;
    const timepoints = experiment.timepoints.map((timepoint, index) => {
        const floor = readCountValue(data, `result_floor_${index}_experiment`, `Floor count at minute ${timepoint.minute}`);
        if (floor === null)
            throw new Error(`Enter the floor count at minute ${timepoint.minute}.`);
        if (total !== null && floor > total)
            throw new Error(`The floor count at minute ${timepoint.minute} cannot exceed the total of ${total}.`);
        return { ...timepoint, counts: { [EXPERIMENT_COUNT_KEY]: { floor, other: null } } };
    });
    if (experiment.status !== "complete") {
        const updated = { ...experiment, timepoints };
        await saveExperiment(updated);
        renderEntry(updated, "Changes to saved samples were saved.");
        return;
    }
    const bloodFed = experiment.bloodFeeding === "Present" ? readCountValue(data, "bloodfed_experiment", "Blood-fed count") : null;
    if (bloodFed !== null && (total === null || !isBloodFedCount(bloodFed, total))) {
        throw new Error("Enter a total and a blood-fed count no greater than that total.");
    }
    const followUp = {
        kd60: readCountValue(data, "followup_kd60_experiment", "kd60"),
        dead24h: readCountValue(data, "followup_dead24h_experiment", "24h dead"),
        alive24h: readCountValue(data, "followup_alive24h_experiment", "24h alive"),
    };
    if (total !== null) {
        if (followUp.dead24h !== null && followUp.alive24h === null)
            followUp.alive24h = complementaryCount(followUp.dead24h, total);
        else if (followUp.alive24h !== null && followUp.dead24h === null)
            followUp.dead24h = complementaryCount(followUp.alive24h, total);
    }
    const hasFollowUp = Object.values(followUp).some((value) => value !== null);
    if (hasFollowUp && (total === null || !isFollowUpCounts(followUp, total))) {
        throw new Error("Enter a total and valid follow-up counts; 24h dead and alive must add up to the total.");
    }
    const updated = {
        ...experiment,
        timepoints,
        totalsPerSide: { [EXPERIMENT_COUNT_KEY]: total },
        followUpCounts: hasFollowUp ? { [EXPERIMENT_COUNT_KEY]: followUp } : {},
        ...(experiment.bloodFeeding === "Present" ? { bloodFedCounts: bloodFed === null ? {} : { [EXPERIMENT_COUNT_KEY]: bloodFed } } : {}),
    };
    await saveExperiment(updated);
    renderResults(updated, "Changes to results were saved.");
}
function captureSampleDraft(experiment) {
    const values = {};
    const inputs = app.querySelectorAll("#sample-form input");
    for (const input of inputs) {
        if (input.value !== input.defaultValue)
            values[input.name] = input.value;
    }
    sampleDraft = { experimentId: experiment.id, minute: nextMinute(experiment), values };
}
function hasEditedResults() {
    const inputs = app.querySelectorAll("#results-form input");
    return Array.from(inputs).some((input) => input.value !== input.defaultValue);
}
function hasEditedSetup() {
    const form = app.querySelector("#overview-form");
    if (!form)
        return false;
    const changedTextFields = Array.from(form.querySelectorAll("input, textarea"))
        .some((field) => field instanceof HTMLInputElement && field.type === "radio"
        ? field.checked !== field.defaultChecked
        : field.value !== field.defaultValue);
    const changedSelections = Array.from(form.querySelectorAll("select"))
        .some((select) => {
        const options = Array.from(select.options);
        return select.value !== (options.find((option) => option.defaultSelected)?.value ?? options[0]?.value ?? "");
    });
    return changedTextFields || changedSelections;
}
function hasUnsavedSample() {
    const form = app.querySelector("#sample-form");
    if (screen === "entry" && form) {
        return Array.from(form.querySelectorAll("input"))
            .some((input) => input.value !== input.defaultValue);
    }
    return sampleDraft?.experimentId === currentId && Object.keys(sampleDraft.values).length > 0;
}
function hasUnsavedExperimentChanges() {
    return hasUnsavedSample()
        || (screen === "setup" && hasEditedSetup())
        || (screen === "results" && hasEditedResults());
}
function listFromTextarea(value) {
    return [...new Set(value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean))];
}
async function saveSettingsForm(form) {
    if (!form.reportValidity())
        return;
    const data = new FormData(form);
    const exposureTypes = listFromTextarea(String(data.get("exposureTypes") ?? ""));
    const mosquitoTypes = listFromTextarea(String(data.get("mosquitoTypes") ?? ""));
    const minuteLines = String(data.get("sampleMinutes") ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const sampleMinutes = minuteLines.map((line) => /^\d+$/.test(line) ? Number(line) : NaN);
    if (exposureTypes.length === 0 || mosquitoTypes.length === 0) {
        throw new Error("Keep at least one exposure type and one mosquito type.");
    }
    if (!isSampleSchedule(sampleMinutes)) {
        throw new Error("Sample times must be whole minutes, starting at 0 and increasing without duplicates.");
    }
    const updated = { key: "lists", exposureTypes, mosquitoTypes, sampleMinutes };
    await putSettings(updated);
    settings = updated;
    renderSettings();
    const message = app.querySelector("#error-message");
    if (message) {
        message.textContent = "Lists saved.";
        message.classList.add("success-message");
        message.hidden = false;
    }
}
async function downloadFile(filename, content, mimeType) {
    await downloadBlob(filename, new Blob([content], { type: mimeType }));
}
function dateStamp() {
    return localDate();
}
async function downloadBackup() {
    const backup = {
        formatVersion: 2,
        exportedAt: new Date().toISOString(),
        settings,
        experiments,
    };
    await downloadFile(`pg-data-entry-backup-${dateStamp()}.json`, JSON.stringify(backup, null, 2), "application/json");
}
async function importBackupFile(input) {
    const file = input.files?.[0];
    if (!file)
        return;
    input.disabled = true;
    try {
        const backup = parseBackup(await file.text());
        const result = await importBackup(backup);
        experiments = (await getExperiments()).sort((a, b) => b.createdAt - a.createdAt);
        const savedSettings = await getSettings();
        if (!savedSettings)
            throw new Error("The imported lists could not be read back.");
        settings = settingsWithDefaults(savedSettings);
        if (savedSettings.mosquitoTypes.length === 0)
            await putSettings(settings);
        renderHome(`Backup imported: ${result.imported} experiment(s) added, ${result.skipped} already present and skipped. Exposure and mosquito lists merged; current sample times kept.`);
    }
    finally {
        input.disabled = false;
        input.value = "";
    }
}
function csvCell(value) {
    return `"${String(value).replaceAll('"', '""')}"`;
}
async function downloadCsv(id) {
    const experiment = getExperiment(id);
    const lines = [
        ["experiment_id", "title", "date", "operator", "exposure", "cage_type", "interval_minutes", "duration_minutes", "timepoint_minute", "window", "side", "mosquito_type", "mosquitoes_total", "mosquitoes_on_floor", "mosquitoes_in_other_parts", "kd60", "24h_dead", "24h_alive", "light_conditions", "co2_presence", "odour_lure_presence", "blood_feeding", "blood_fed", "experiment_type"].map(csvCell).join(","),
    ];
    for (const timepoint of experiment.timepoints) {
        if (experiment.experimentType === "free-flight") {
            const followUp = experiment.followUpCounts?.[EXPERIMENT_COUNT_KEY];
            lines.push([
                experiment.id, experiment.title, experiment.date, experiment.operator, experiment.exposure, "",
                experiment.intervalMinutes ?? "", experiment.durationMinutes, timepoint.minute, "", "", experiment.mosquitoType,
                experiment.totalsPerSide[EXPERIMENT_COUNT_KEY] ?? "", timepoint.counts[EXPERIMENT_COUNT_KEY]?.floor ?? "", "",
                followUp?.kd60 ?? "", followUp?.dead24h ?? "", followUp?.alive24h ?? "",
                experiment.lightConditions ?? "", experiment.co2Presence ?? "", experiment.odourLurePresence ?? "",
                experiment.bloodFeeding ?? "", experiment.bloodFeeding === "Present" ? experiment.bloodFedCounts?.[EXPERIMENT_COUNT_KEY] ?? "" : "",
                "Free Flight",
            ].map(csvCell).join(","));
            continue;
        }
        for (const windowNumber of WINDOWS) {
            for (const side of sidesFor(experiment)) {
                const followUp = experiment.followUpCounts?.[countKey(windowNumber, side)];
                const total = sideTotal(experiment, windowNumber, side);
                lines.push([
                    experiment.id,
                    experiment.title,
                    experiment.date,
                    experiment.operator,
                    experiment.exposure,
                    experiment.cageType,
                    experiment.intervalMinutes ?? "",
                    experiment.durationMinutes,
                    timepoint.minute,
                    windowNumber,
                    side,
                    subjectFor(experiment, windowNumber, side),
                    isEmptySide(experiment, windowNumber, side) ? "" : total ?? "",
                    isEmptySide(experiment, windowNumber, side) ? "" : resolvedCount(experiment, timepoint, windowNumber, side, "floor") ?? "",
                    isEmptySide(experiment, windowNumber, side) ? "" : resolvedCount(experiment, timepoint, windowNumber, side, "other") ?? "",
                    isEmptySide(experiment, windowNumber, side) ? "" : followUp?.kd60 ?? "",
                    isEmptySide(experiment, windowNumber, side) ? "" : followUp?.dead24h ?? "",
                    isEmptySide(experiment, windowNumber, side) ? "" : followUp?.alive24h ?? "",
                    experiment.lightConditions ?? "",
                    experiment.co2Presence ?? "",
                    experiment.odourLurePresence ?? "",
                    experiment.bloodFeeding ?? "",
                    isEmptySide(experiment, windowNumber, side) || experiment.bloodFeeding !== "Present"
                        ? "" : experiment.bloodFedCounts?.[countKey(windowNumber, side)] ?? "",
                    "Cage Based",
                ].map(csvCell).join(","));
            }
        }
    }
    await downloadFile(`${experiment.title.trim() || "experiment"}-${experiment.date}.csv`, lines.join("\r\n"), "text/csv;charset=utf-8");
}
async function handleClick(button) {
    const action = button.dataset.action;
    const id = button.dataset.id;
    const leavesExperiment = ["home", "settings", "new"].includes(action ?? "");
    const losesChanges = (leavesExperiment && hasUnsavedExperimentChanges())
        || (screen === "results" && ["resume-entry", "edit-overview", "view-charts"].includes(action ?? "") && hasEditedResults())
        || (screen === "setup" && action === "cancel-setup" && hasEditedSetup());
    if (losesChanges && !window.confirm("You have unsaved changes. Stay to save them, or leave and discard them?"))
        return;
    if (leavesExperiment && sampleDraft?.experimentId === currentId)
        sampleDraft = null;
    switch (action) {
        case "home":
            renderHome();
            break;
        case "new":
            renderSetup();
            break;
        case "settings":
            renderSettings();
            break;
        case "open": {
            if (!id)
                throw new Error("The experiment link is missing its ID.");
            const experiment = getExperiment(id);
            if (experiment.status === "complete")
                renderResults(experiment);
            else
                renderEntry(experiment);
            break;
        }
        case "edit-setup": {
            if (!id)
                throw new Error("The experiment link is missing its ID.");
            renderSetup(getExperiment(id));
            break;
        }
        case "edit-overview": {
            if (!id)
                throw new Error("The experiment link is missing its ID.");
            renderSetup(getExperiment(id));
            break;
        }
        case "cancel-setup": {
            const experiment = getExperiment();
            if (experiment.status === "draft")
                renderHome();
            else
                renderResults(experiment);
            break;
        }
        case "start":
            await startExperiment();
            break;
        case "review-samples": {
            const experiment = getExperiment();
            captureSampleDraft(experiment);
            renderResults(experiment);
            break;
        }
        case "resume-entry":
            renderEntry(getExperiment());
            break;
        case "view-charts":
            renderCharts(getExperiment());
            break;
        case "back-to-results": {
            renderResults(getExperiment());
            const heading = app.querySelector("main h1");
            if (!heading)
                throw new Error("The results heading is missing.");
            heading.tabIndex = -1;
            heading.focus({ preventScroll: true });
            window.scrollTo(0, 0);
            break;
        }
        case "abandon":
            await abandonExperiment();
            break;
        case "delete": {
            if (!id)
                throw new Error("The experiment link is missing its ID.");
            const experiment = getExperiment(id);
            const title = experiment.title.trim() || "Untitled experiment";
            if (window.confirm(`Delete "${title}"? This permanently removes the experiment and its saved readings from this browser. Backups are not affected.`)) {
                await removeExperiment(experiment);
            }
            break;
        }
        case "backup":
            await downloadBackup();
            break;
        case "chart-png":
            await downloadChart(button.dataset.index);
            break;
        case "followup-chart-png": {
            const canvas = app.querySelector("#followup-chart");
            if (!canvas)
                throw new Error("There is no follow-up chart to save.");
            await downloadCanvas(canvas, followUpChartFilename(getExperiment()));
            break;
        }
        case "csv":
            if (!id)
                throw new Error("The export link is missing its experiment ID.");
            await downloadCsv(id);
            break;
    }
}
app.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element))
        return;
    const button = target.closest("button[data-action]");
    if (button)
        run(() => handleClick(button));
});
window.addEventListener("beforeunload", (event) => {
    if (!hasUnsavedExperimentChanges())
        return;
    event.preventDefault();
    event.returnValue = "";
});
app.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement))
        return;
    if (target.dataset.totalSide) {
        const form = target.form;
        if (!form) {
            showError(new Error("The results form is missing."));
            return;
        }
        const side = target.dataset.totalSide;
        const fields = ["kd60", "dead24h", "alive24h"].map((name) => form.elements.namedItem(`followup_${name}_${side}`));
        if (fields.some((field) => !(field instanceof HTMLInputElement))) {
            showError(new Error("The follow-up fields are missing."));
            return;
        }
        const inputs = fields.filter((field) => field instanceof HTMLInputElement);
        const total = target.valueAsNumber;
        const validTotal = target.validity.valid && Number.isInteger(total) && total >= 0;
        const hasCounts = inputs.some((input) => input.value !== "");
        for (const input of inputs) {
            input.disabled = !validTotal && !hasCounts;
            input.max = validTotal ? String(total) : "";
        }
        if (getExperiment().bloodFeeding === "Present") {
            const bloodFed = form.elements.namedItem(`bloodfed_${side}`);
            if (!(bloodFed instanceof HTMLInputElement)) {
                showError(new Error("The blood-fed count field is missing."));
                return;
            }
            bloodFed.disabled = !validTotal && bloodFed.value === "";
            bloodFed.max = validTotal ? String(total) : "";
        }
        const label = form.querySelector(`[data-total-label="${side}"]`);
        if (label)
            label.textContent = validTotal ? `Total: ${total}` : "";
        return;
    }
    if (!target.dataset.followupPeer)
        return;
    const peer = target.form?.elements.namedItem(target.dataset.followupPeer);
    if (!(peer instanceof HTMLInputElement)) {
        showError(new Error("The matching 24-hour count is missing."));
        return;
    }
    if (target.max === "") {
        if (target.value === "")
            peer.value = "";
        return;
    }
    const complement = complementaryCount(target.valueAsNumber, Number(target.max));
    peer.value = complement === null ? "" : String(complement);
});
app.addEventListener("change", (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.name === "experimentType") {
        updateSetupType(target.value === "free-flight", false);
        return;
    }
    if (target instanceof HTMLInputElement && target.id === "backup-file") {
        run(() => importBackupFile(target));
        return;
    }
    if (target instanceof HTMLInputElement && (target.id === "chart-smooth" || target.id === "chart-averages")) {
        if (target.id === "chart-smooth")
            chartSmooth = target.checked;
        else
            chartAverages = target.checked;
        run(async () => renderChart(getExperiment()));
        return;
    }
    if (!(target instanceof HTMLSelectElement) || target.name !== "cageType")
        return;
    const form = target.form;
    if (!form)
        return;
    captureSubjectDrafts(form);
    const cageType = readChoice(target.value, ["single", "dual"], "cage type");
    refreshSubjectFields(cageType);
});
app.addEventListener("submit", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLFormElement))
        return;
    event.preventDefault();
    run(async () => {
        switch (target.id) {
            case "overview-form":
                await saveSetup(target);
                break;
            case "sample-form":
                await saveSample(target);
                break;
            case "results-form":
                await saveResults(target);
                break;
            case "settings-form":
                await saveSettingsForm(target);
                break;
        }
    });
});
async function initialize() {
    let savedSettings = await getSettings();
    experiments = await getExperiments();
    if (!savedSettings && experiments.length === 0) {
        const response = await fetch("./example_backup/pg-data-entry-example-experiment-backup-2026-12-09.json");
        if (!response.ok)
            throw new Error(`Could not load the example experiment (HTTP ${response.status}). Check that the example backup is deployed.`);
        const example = parseBackup(await response.text());
        if (example.experiments.length !== 1 || example.experiments[0].status !== "complete") {
            throw new Error("The example backup must contain one completed experiment.");
        }
        await seedExampleIfNew(example.experiments, DEFAULT_SETTINGS);
        [savedSettings, experiments] = await Promise.all([getSettings(), getExperiments()]);
    }
    experiments.sort((a, b) => b.createdAt - a.createdAt);
    settings = settingsWithDefaults(savedSettings);
    if (!isSampleSchedule(settings.sampleMinutes))
        throw new Error("The saved sample times are invalid. Restore a backup or correct the saved lists.");
    if (!savedSettings || savedSettings.sampleMinutes === undefined || savedSettings.mosquitoTypes.length === 0) {
        await putSettings(settings);
    }
    renderHome();
}
run(initialize);
