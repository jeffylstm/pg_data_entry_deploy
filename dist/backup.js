import { NONE_SUBJECT } from "./types.js";
import { isSampleSchedule } from "./schedule.js";
import { isFollowUpCounts } from "./follow-up.js";
import { EXPERIMENT_COUNT_KEY, isBloodFedCount } from "./counts.js";
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isStringList(value) {
    return Array.isArray(value) && value.every((item) => typeof item === "string" && item.trim() !== "");
}
function isSettings(value) {
    return isRecord(value) && value.key === "lists"
        && isStringList(value.exposureTypes) && isStringList(value.mosquitoTypes)
        && (value.sampleMinutes === undefined || isSampleSchedule(value.sampleMinutes));
}
function isNullableNumber(value) {
    return value === null || (typeof value === "number" && Number.isFinite(value));
}
function isCountValue(value) {
    return value === null || (typeof value === "number" && Number.isInteger(value) && value >= 0);
}
function isReadingCounts(value, allowEmpty = false) {
    if (!isRecord(value) || Object.keys(value).some((key) => key !== "floor" && key !== "other"))
        return false;
    return isCountValue(value.floor) && isCountValue(value.other)
        && (allowEmpty || value.floor !== null || value.other !== null);
}
function isExperiment(value) {
    if (!isRecord(value))
        return false;
    const strings = ["id", "title", "date", "startTime", "operator", "chamber", "exposure", "fanSpeed", "baffle", "notes"];
    if (strings.some((key) => typeof value[key] !== "string") || value.id === "")
        return false;
    if (value.experimentType !== undefined && value.experimentType !== "cage-based" && value.experimentType !== "free-flight")
        return false;
    if (value.status !== "draft" && value.status !== "in-progress" && value.status !== "complete")
        return false;
    if (!isNullableNumber(value.concentration) || !isNullableNumber(value.temperature) || !isNullableNumber(value.humidity))
        return false;
    if (value.lightConditions !== undefined && value.lightConditions !== null
        && value.lightConditions !== "Light" && value.lightConditions !== "Dark")
        return false;
    for (const presence of [value.co2Presence, value.odourLurePresence, value.bloodFeeding]) {
        if (presence !== undefined && presence !== null && presence !== "Present" && presence !== "Absent")
            return false;
    }
    let schedule;
    if (value.sampleMinutes !== undefined) {
        if (!isSampleSchedule(value.sampleMinutes) || value.intervalMinutes !== null
            || value.durationMinutes !== value.sampleMinutes[value.sampleMinutes.length - 1])
            return false;
        schedule = value.sampleMinutes;
    }
    else {
        if (typeof value.intervalMinutes !== "number" || !Number.isInteger(value.intervalMinutes) || value.intervalMinutes < 1)
            return false;
        if (typeof value.durationMinutes !== "number" || !Number.isInteger(value.durationMinutes)
            || value.durationMinutes < value.intervalMinutes || value.durationMinutes > 60
            || value.durationMinutes % value.intervalMinutes !== 0)
            return false;
        const interval = value.intervalMinutes;
        schedule = Array.from({ length: value.durationMinutes / interval + 1 }, (_, index) => index * interval);
    }
    if (typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt)
        || typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt)
        || !isNullableNumber(value.startedAt))
        return false;
    if ((value.status === "draft") !== (value.startedAt === null))
        return false;
    if (!Array.isArray(value.timepoints) || !isRecord(value.totalsPerSide))
        return false;
    if (value.timepoints.length > schedule.length
        || (value.status === "draft" && value.timepoints.length !== 0)
        || (value.status === "complete" && value.timepoints.length !== schedule.length)
        || (value.status === "in-progress" && value.timepoints.length === schedule.length))
        return false;
    if (value.experimentType === "free-flight") {
        if (typeof value.mosquitoType !== "string" || !value.mosquitoType.trim() || value.mosquitoType === NONE_SUBJECT
            || value.cageType !== undefined || value.windowSubjects !== undefined
            || Object.keys(value.totalsPerSide).length !== 1)
            return false;
        const total = value.totalsPerSide[EXPERIMENT_COUNT_KEY];
        if (!isCountValue(total) || (value.status !== "complete" && total !== null))
            return false;
        for (const [index, timepoint] of value.timepoints.entries()) {
            if (!isRecord(timepoint) || timepoint.minute !== schedule[index] || !isRecord(timepoint.counts)
                || Object.keys(timepoint.counts).length !== 1)
                return false;
            const counts = timepoint.counts[EXPERIMENT_COUNT_KEY];
            if (!isReadingCounts(counts) || counts.floor === null || counts.other !== null
                || (typeof total === "number" && counts.floor > total))
                return false;
        }
        if (value.bloodFedCounts !== undefined) {
            if (value.bloodFeeding !== "Present" || value.status !== "complete" || !isRecord(value.bloodFedCounts))
                return false;
            for (const [key, count] of Object.entries(value.bloodFedCounts)) {
                if (key !== EXPERIMENT_COUNT_KEY || typeof total !== "number" || !isBloodFedCount(count, total))
                    return false;
            }
        }
        if (value.followUpCounts !== undefined) {
            if (value.status !== "complete" || !isRecord(value.followUpCounts))
                return false;
            for (const [key, counts] of Object.entries(value.followUpCounts)) {
                if (key !== EXPERIMENT_COUNT_KEY || typeof total !== "number" || !isFollowUpCounts(counts, total))
                    return false;
            }
        }
        return true;
    }
    if (value.cageType !== "single" && value.cageType !== "dual")
        return false;
    const windowSubjects = value.windowSubjects;
    if (!isRecord(windowSubjects))
        return false;
    const windows = [1, 2, 3, 4];
    const sides = value.cageType === "single" ? ["single"] : ["left", "right"];
    const keys = new Set(windows.flatMap((windowNumber) => sides.map((side) => `${windowNumber}:${side}`)));
    if (Object.keys(value.totalsPerSide).length !== keys.size)
        return false;
    for (const key of keys) {
        const total = value.totalsPerSide[key];
        if (!isCountValue(total) || (value.status !== "complete" && total !== null))
            return false;
    }
    const emptySides = new Set();
    for (const windowNumber of windows) {
        const subjects = windowSubjects[String(windowNumber)];
        if (!isRecord(subjects) || typeof subjects.single !== "string"
            || typeof subjects.left !== "string" || typeof subjects.right !== "string"
            || sides.some((side) => typeof subjects[side] !== "string" || subjects[side] === ""))
            return false;
        for (const side of sides) {
            if (subjects[side] === NONE_SUBJECT)
                emptySides.add(`${windowNumber}:${side}`);
        }
    }
    if ([...keys].every((key) => emptySides.has(key)))
        return false;
    if (value.bloodFedCounts !== undefined) {
        if (value.bloodFeeding !== "Present" || value.status !== "complete" || !isRecord(value.bloodFedCounts))
            return false;
        for (const [key, count] of Object.entries(value.bloodFedCounts)) {
            const total = value.totalsPerSide[key];
            if (!keys.has(key) || emptySides.has(key) || typeof total !== "number" || !isBloodFedCount(count, total))
                return false;
        }
    }
    if (value.followUpCounts !== undefined) {
        if (value.status !== "complete" || !isRecord(value.followUpCounts))
            return false;
        for (const [key, counts] of Object.entries(value.followUpCounts)) {
            const total = value.totalsPerSide[key];
            if (!keys.has(key) || typeof total !== "number" || !isFollowUpCounts(counts, total))
                return false;
        }
    }
    for (const [index, timepoint] of value.timepoints.entries()) {
        if (!isRecord(timepoint) || timepoint.minute !== schedule[index] || !isRecord(timepoint.counts)
            || Object.keys(timepoint.counts).length !== keys.size)
            return false;
        for (const windowNumber of windows) {
            for (const side of sides) {
                const key = `${windowNumber}:${side}`;
                const counts = timepoint.counts[key];
                const total = value.totalsPerSide[key];
                const empty = emptySides.has(key);
                if (!isReadingCounts(counts, empty))
                    return false;
                if (typeof total === "number") {
                    if ((counts.floor !== null && counts.floor > total) || (counts.other !== null && counts.other > total))
                        return false;
                    if (counts.floor !== null && counts.other !== null && counts.floor + counts.other !== total)
                        return false;
                }
            }
        }
    }
    return true;
}
export function parseBackup(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch (error) {
        if (error instanceof SyntaxError)
            throw new Error("This is not a valid JSON backup file.");
        throw error;
    }
    if (!isRecord(value) || value.formatVersion !== 2 || !isSettings(value.settings) || !Array.isArray(value.experiments)) {
        throw new Error("This is not a supported PG Data Entry backup (format version 2).");
    }
    const experiments = [];
    for (const [index, experiment] of value.experiments.entries()) {
        if (!isExperiment(experiment))
            throw new Error(`Experiment ${index + 1} in the backup is incomplete or invalid. Nothing was imported.`);
        experiments.push(experiment);
    }
    return { settings: value.settings, experiments };
}
