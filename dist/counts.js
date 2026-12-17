import { NONE_SUBJECT } from "./types.js";
export const EXPERIMENT_COUNT_KEY = "experiment";
export function isBloodFedCount(value, total) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= total;
}
export function countKey(windowNumber, side) {
    return `${windowNumber}:${side}`;
}
export function emptySideTotals(cageType) {
    const windows = [1, 2, 3, 4];
    const sides = cageType === "single" ? ["single"] : ["left", "right"];
    const totals = {};
    for (const windowNumber of windows) {
        for (const side of sides)
            totals[countKey(windowNumber, side)] = null;
    }
    return totals;
}
export function enteredCount(timepoint, windowNumber, side, region) {
    return timepoint.counts[countKey(windowNumber, side)]?.[region] ?? null;
}
export function sideTotal(experiment, windowNumber, side) {
    return experiment.totalsPerSide[countKey(windowNumber, side)] ?? null;
}
export function isEmptySide(experiment, windowNumber, side) {
    return experiment.windowSubjects[windowNumber][side] === NONE_SUBJECT;
}
export function hasAllTotals(experiment) {
    if (experiment.experimentType === "free-flight")
        return experiment.totalsPerSide[EXPERIMENT_COUNT_KEY] != null;
    const sides = experiment.cageType === "single" ? ["single"] : ["left", "right"];
    const windows = [1, 2, 3, 4];
    const occupied = windows.flatMap((windowNumber) => sides
        .filter((side) => !isEmptySide(experiment, windowNumber, side))
        .map((side) => sideTotal(experiment, windowNumber, side)));
    return occupied.length > 0 && occupied.every((total) => total !== null);
}
export function resolvedCount(experiment, timepoint, windowNumber, side, region) {
    if (isEmptySide(experiment, windowNumber, side))
        return null;
    const entered = enteredCount(timepoint, windowNumber, side, region);
    if (entered !== null)
        return entered;
    const total = sideTotal(experiment, windowNumber, side);
    const opposite = enteredCount(timepoint, windowNumber, side, region === "floor" ? "other" : "floor");
    if (total === null || opposite === null)
        return null;
    const inferred = total - opposite;
    if (inferred < 0) {
        throw new Error(`Saved counts exceed the total for window ${windowNumber}, ${side}.`);
    }
    return inferred;
}
