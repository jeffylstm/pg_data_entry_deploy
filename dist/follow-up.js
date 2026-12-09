export function complementaryCount(count, total) {
    if (!Number.isInteger(count) || count < 0 || count > total)
        return null;
    return total - count;
}
export function isFollowUpCounts(value, population) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return false;
    const counts = value;
    const names = ["kd60", "dead24h", "alive24h"];
    if (Object.keys(counts).some((key) => !names.includes(key)))
        return false;
    for (const name of names) {
        const count = counts[name];
        if (count !== null && (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > population))
            return false;
    }
    const { dead24h, alive24h } = counts;
    return (dead24h === null && alive24h === null)
        || (typeof dead24h === "number" && typeof alive24h === "number" && dead24h + alive24h === population);
}
