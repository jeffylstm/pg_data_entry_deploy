export const DEFAULT_SAMPLE_MINUTES = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 25, 30, 35, 40, 45, 50, 55, 60];
export function isSampleSchedule(value) {
    return Array.isArray(value) && value.length > 0 && value[0] === 0
        && value.every((minute, index) => Number.isSafeInteger(minute) && minute >= 0
            && minute <= Math.floor(Number.MAX_SAFE_INTEGER / 60_000)
            && (index === 0 || minute > value[index - 1]));
}
export function sampleSchedule(experiment) {
    if (experiment.sampleMinutes !== undefined) {
        if (!isSampleSchedule(experiment.sampleMinutes))
            throw new Error("The experiment's sample schedule is invalid.");
        return experiment.sampleMinutes;
    }
    const { intervalMinutes, durationMinutes } = experiment;
    if (intervalMinutes === null || !Number.isInteger(intervalMinutes) || intervalMinutes < 1
        || !Number.isInteger(durationMinutes) || durationMinutes < intervalMinutes || durationMinutes > 60
        || durationMinutes % intervalMinutes !== 0) {
        throw new Error("The experiment's sample schedule is invalid.");
    }
    return Array.from({ length: durationMinutes / intervalMinutes + 1 }, (_, index) => index * intervalMinutes);
}
