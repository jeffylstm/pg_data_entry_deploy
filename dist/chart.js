import { EXPERIMENT_COUNT_KEY, countKey, hasAllTotals, isEmptySide, resolvedCount, sideTotal } from "./counts.js";
import { isFollowUpCounts } from "./follow-up.js";
const REGION_COLORS = { floor: "#0072b2", other: "#d55e00" };
const DASHES = [[10, 4], [3, 4], [12, 4, 3, 4], [2, 3], [16, 5], [8, 3, 2, 3, 2, 3], [6, 6], [14, 3, 3, 3]];
const WINDOWS = [1, 2, 3, 4];
export function chartTitle(experiment, mosquitoType) {
    const exposure = experiment.exposure || "Not specified";
    const concentration = experiment.concentration === null ? "Not specified" : `${experiment.concentration} mg`;
    const chamber = `CH_${experiment.chamber.toLowerCase()}`;
    return `${experiment.date || "Date not specified"} · ${chamber} · ${mosquitoType} · Exposure: ${exposure} · Conc: ${concentration}`;
}
function filenamePart(value) {
    const safe = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").trim().slice(0, 60).replace(/[. ]+$/, "");
    return safe || "not-specified";
}
export function chartFilename(experiment, mosquitoType) {
    const concentration = experiment.concentration === null ? "not-specified" : `${experiment.concentration} mg`;
    const chamber = `CH_${filenamePart(experiment.chamber.toLowerCase())}`;
    return `${filenamePart(experiment.date)}_${chamber}_${filenamePart(mosquitoType)}_${filenamePart(experiment.exposure)}_${concentration}.png`;
}
export function followUpChartFilename(experiment) {
    const concentration = experiment.concentration === null ? "not-specified" : `${experiment.concentration} mg`;
    return `${filenamePart(experiment.date)}_CH_${filenamePart(experiment.chamber.toLowerCase())}_follow-up_${filenamePart(experiment.exposure)}_${concentration}.png`;
}
export function followUpChartData(experiment) {
    if (experiment.experimentType === "free-flight") {
        throw new Error("The cage follow-up chart is not available for free-flight experiments.");
    }
    if (experiment.status !== "complete" || !hasAllTotals(experiment)) {
        return { ready: false, zeroTotalCount: 0, strains: [] };
    }
    const sides = experiment.cageType === "single" ? ["single"] : ["left", "right"];
    const groups = new Map();
    let ready = true;
    let zeroTotalCount = 0;
    for (const windowNumber of WINDOWS) {
        for (const side of sides) {
            if (isEmptySide(experiment, windowNumber, side))
                continue;
            const total = sideTotal(experiment, windowNumber, side);
            if (total === null)
                throw new Error("A cage or side total is missing.");
            if (total === 0) {
                zeroTotalCount++;
                continue;
            }
            const followUp = experiment.followUpCounts?.[countKey(windowNumber, side)];
            if (!followUp) {
                ready = false;
                continue;
            }
            if (!isFollowUpCounts(followUp, total)) {
                throw new Error(`Invalid follow-up counts for window ${windowNumber}, ${side}.`);
            }
            if (followUp.kd60 === null || followUp.dead24h === null) {
                ready = false;
                continue;
            }
            const mosquitoType = experiment.windowSubjects[windowNumber][side];
            let group = groups.get(mosquitoType);
            if (!group) {
                group = { mosquitoType, kd60: [], mortality: [] };
                groups.set(mosquitoType, group);
            }
            const label = `Window ${windowNumber}${side === "single" ? "" : ` ${side}`}`;
            group.kd60.push({ label, percentage: followUp.kd60 / total * 100 });
            group.mortality.push({ label, percentage: followUp.dead24h / total * 100 });
        }
    }
    return { ready, zeroTotalCount, strains: [...groups.values()].sort((a, b) => a.mosquitoType.localeCompare(b.mosquitoType)) };
}
export function drawFollowUpChart(canvas, experiment) {
    const data = followUpChartData(experiment);
    if (!data.ready || !data.strains.length) {
        throw new Error("Save totals, kd60 and 24-hour counts for every cage or side before generating the follow-up chart.");
    }
    const context = canvas.getContext("2d");
    if (!context)
        throw new Error("The browser could not draw the follow-up chart.");
    const width = Math.max(1200, 200 * data.strains.length + 140);
    const plot = { left: 90, top: 130, right: width - 40, bottom: 580 };
    const groupWidth = (plot.right - plot.left) / data.strains.length;
    const barWidth = Math.min(65, groupWidth * 0.26);
    context.font = "16px sans-serif";
    const labelLines = data.strains.map((strain) => wrapText(context, strain.mosquitoType, groupWidth - 16));
    const height = plot.bottom + 110 + Math.max(...labelLines.map((lines) => lines.length)) * 20;
    canvas.width = width;
    canvas.height = height;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#17211d";
    context.font = "bold 23px sans-serif";
    context.fillText(chartTitle(experiment, "All strains"), plot.left, 35, width - 130);
    context.font = "16px sans-serif";
    context.fillText("Mean percentages and individual cage/side values", plot.left, 64);
    context.fillStyle = "#0072b2";
    context.fillRect(plot.left, 82, 16, 16);
    context.fillStyle = "#17211d";
    context.fillText("kd60", plot.left + 23, 96);
    context.fillStyle = "#d55e00";
    context.fillRect(plot.left + 120, 82, 16, 16);
    context.fillStyle = "#17211d";
    context.fillText("24h mortality", plot.left + 143, 96);
    context.fillText("Black points: individual cages/sides", plot.left + 300, 96);
    const y = (percentage) => plot.bottom - percentage / 100 * (plot.bottom - plot.top);
    context.font = "15px sans-serif";
    context.textAlign = "right";
    for (let tick = 0; tick <= 100; tick += 20) {
        context.strokeStyle = "#dce5df";
        context.beginPath();
        context.moveTo(plot.left, y(tick));
        context.lineTo(plot.right, y(tick));
        context.stroke();
        context.fillStyle = "#45554d";
        context.fillText(`${tick}%`, plot.left - 12, y(tick) + 5);
    }
    context.save();
    context.translate(23, (plot.top + plot.bottom) / 2);
    context.rotate(-Math.PI / 2);
    context.textAlign = "center";
    context.fillStyle = "#17211d";
    context.font = "bold 16px sans-serif";
    context.fillText("Percentage", 0, 0);
    context.restore();
    data.strains.forEach((strain, index) => {
        const center = plot.left + (index + 0.5) * groupWidth;
        const bars = [
            { points: strain.kd60, color: "#0072b2", x: center - barWidth * 0.6 },
            { points: strain.mortality, color: "#d55e00", x: center + barWidth * 0.6 },
        ];
        for (const bar of bars) {
            const mean = bar.points.reduce((sum, point) => sum + point.percentage, 0) / bar.points.length;
            context.fillStyle = bar.color;
            context.fillRect(bar.x - barWidth / 2, y(mean), barWidth, plot.bottom - y(mean));
            bar.points.forEach((point, pointIndex) => {
                const offset = bar.points.length === 1 ? 0 : (pointIndex / (bar.points.length - 1) - 0.5) * barWidth * 0.7;
                context.beginPath();
                context.arc(bar.x + offset, y(point.percentage), 4, 0, Math.PI * 2);
                context.fillStyle = "#17211d";
                context.fill();
                context.strokeStyle = "#ffffff";
                context.lineWidth = 1;
                context.stroke();
            });
        }
        context.fillStyle = "#17211d";
        context.font = "16px sans-serif";
        context.textAlign = "center";
        labelLines[index].forEach((line, lineIndex) => context.fillText(line, center, plot.bottom + 25 + lineIndex * 20, groupWidth - 16));
    });
    context.textAlign = "center";
    if (data.zeroTotalCount) {
        context.font = "14px sans-serif";
        context.fillStyle = "#45554d";
        context.fillText("Cages or sides with zero total are excluded.", (plot.left + plot.right) / 2, height - 50);
    }
    context.fillStyle = "#17211d";
    context.font = "bold 16px sans-serif";
    context.fillText("Strain", (plot.left + plot.right) / 2, height - 25);
}
// LOESS estimates each point using a locally weighted straight line.
export function loess(points, span = 0.6) {
    if (!Number.isFinite(span) || span <= 0 || span > 1)
        throw new Error("LOESS span must be greater than zero and at most one.");
    if (points.length < 3)
        return points.map((point) => ({ ...point }));
    const neighbors = Math.min(points.length, Math.max(4, Math.ceil(points.length * span)));
    return points.map((point) => {
        const distances = points.map((other) => Math.abs(other.minute - point.minute)).sort((a, b) => a - b);
        const bandwidth = distances[neighbors - 1] * 1.000001;
        if (bandwidth === 0)
            return { ...point };
        let weightSum = 0;
        let xSum = 0;
        let ySum = 0;
        let xxSum = 0;
        let xySum = 0;
        for (const other of points) {
            const x = other.minute - point.minute;
            const ratio = Math.abs(x) / bandwidth;
            if (ratio >= 1)
                continue;
            const weight = (1 - ratio ** 3) ** 3;
            weightSum += weight;
            xSum += weight * x;
            ySum += weight * other.count;
            xxSum += weight * x * x;
            xySum += weight * x * other.count;
        }
        const determinant = weightSum * xxSum - xSum * xSum;
        const fitted = Math.abs(determinant) < 1e-12
            ? ySum / weightSum
            : (ySum * xxSum - xSum * xySum) / determinant;
        return { minute: point.minute, count: fitted };
    });
}
export function chartData(experiment, smooth, region = "floor") {
    if (experiment.experimentType === "free-flight") {
        if (region !== "floor")
            return { series: [], summaries: [] };
        const points = experiment.timepoints.map((timepoint) => {
            const count = timepoint.counts[EXPERIMENT_COUNT_KEY]?.floor;
            if (count == null)
                throw new Error("A free-flight floor count is missing.");
            return { minute: timepoint.minute, count };
        });
        return { series: [{ label: experiment.mosquitoType, mosquitoType: experiment.mosquitoType, dash: [], points: smooth ? loess(points, 0.3) : points }], summaries: [] };
    }
    const sides = experiment.cageType === "single" ? ["single"] : ["left", "right"];
    const rawSeries = WINDOWS.flatMap((windowNumber) => sides.flatMap((side, sideIndex) => {
        if (isEmptySide(experiment, windowNumber, side))
            return [];
        const mosquitoType = experiment.windowSubjects[windowNumber][side];
        const points = experiment.timepoints.flatMap((timepoint) => {
            const count = resolvedCount(experiment, timepoint, windowNumber, side, region);
            return count === null ? [] : [{ minute: timepoint.minute, count }];
        });
        return [{
                label: `Window ${windowNumber}${side === "single" ? "" : ` ${side}`} - ${mosquitoType}`,
                mosquitoType,
                dash: DASHES[(windowNumber - 1) * sides.length + sideIndex],
                points: smooth ? loess(points) : points,
            }];
    }));
    const types = [...new Set(rawSeries.map((series) => series.mosquitoType))].sort();
    const series = rawSeries;
    const summaries = types.map((mosquitoType) => {
        const matching = series.filter((item) => item.mosquitoType === mosquitoType);
        return {
            mosquitoType,
            points: experiment.timepoints.flatMap((timepoint) => {
                const values = matching.flatMap((item) => {
                    const point = item.points.find((candidate) => candidate.minute === timepoint.minute);
                    return point === undefined ? [] : [point.count];
                });
                if (values.length === 0)
                    return [];
                return {
                    minute: timepoint.minute,
                    average: values.reduce((sum, count) => sum + count, 0) / values.length,
                    minimum: Math.min(...values),
                    maximum: Math.max(...values),
                };
            }),
        };
    });
    return { series, summaries };
}
function wrapText(context, text, width) {
    const words = text.split(/\s+/);
    const lines = [];
    let line = "";
    for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (line && context.measureText(candidate).width > width) {
            lines.push(line);
            line = word;
        }
        else {
            line = candidate;
        }
    }
    if (line)
        lines.push(line);
    return lines;
}
export function drawChart(canvas, experiment, options) {
    if (!hasAllTotals(experiment)) {
        throw new Error("Enter totals for every cage or side before generating charts.");
    }
    const context = canvas.getContext("2d");
    if (!context)
        throw new Error("The browser could not draw the chart.");
    const floor = chartData(experiment, options.smooth, "floor");
    const other = chartData(experiment, options.smooth, "other");
    const series = floor.series.flatMap((item, index) => item.mosquitoType === options.mosquitoType ? [
        { ...item, region: "floor", color: REGION_COLORS.floor },
        ...(experiment.experimentType === "free-flight" ? [] : [{ ...other.series[index], region: "other", color: REGION_COLORS.other }]),
    ] : []);
    const summaries = floor.summaries.flatMap((item, index) => item.mosquitoType === options.mosquitoType ? [
        { ...item, region: "floor", color: REGION_COLORS.floor },
        { ...other.summaries[index], region: "other", color: REGION_COLORS.other },
    ] : []);
    if (!series.length)
        throw new Error(`No readings found for mosquito type "${options.mosquitoType}".`);
    const legendEntries = [
        ...series.map((item) => ({ text: `${item.label} - ${item.region}`, color: item.color, dash: item.dash, average: false, region: item.region })),
        ...(options.showAverages ? summaries.map((item) => ({
            text: `${item.mosquitoType} ${item.region} average (shaded: min-max)`,
            color: item.color, dash: item.region === "floor" ? [] : [12, 6], average: true, region: item.region,
        })) : []),
    ];
    const width = 1200;
    context.font = "bold 23px sans-serif";
    const titleLines = wrapText(context, chartTitle(experiment, options.mosquitoType), width - 180);
    const titleOffset = (titleLines.length - 1) * 28;
    const plot = { left: 90, top: 110 + titleOffset, right: 1160, bottom: 560 + titleOffset };
    context.font = "16px sans-serif";
    const legendLines = legendEntries.map((entry) => wrapText(context, entry.text, 460));
    const legendRowHeights = [];
    for (let index = 0; index < legendEntries.length; index += 2) {
        legendRowHeights.push(Math.max(legendLines[index].length, legendLines[index + 1]?.length ?? 0) * 22 + 10);
    }
    const height = 650 + titleOffset + legendRowHeights.reduce((sum, row) => sum + row, 0) + 35;
    canvas.width = width;
    canvas.height = height;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#17211d";
    context.font = "bold 23px sans-serif";
    titleLines.forEach((line, index) => context.fillText(line, plot.left, 38 + index * 28, width - 180));
    context.font = "15px sans-serif";
    const subtitle = `${experiment.title || "Experiment results"} · ${experiment.experimentType === "free-flight" ? "floor counts" : "floor and other parts of cage"} · ${options.smooth ? "LOESS smoothed" : experiment.experimentType === "free-flight" ? "Recorded counts" : "Recorded and inferred counts"}`;
    context.fillText(subtitle, plot.left, 66 + titleOffset, width - 180);
    const plottedCounts = series.flatMap((item) => item.points.map((point) => point.count));
    const totals = Object.values(experiment.totalsPerSide).filter((total) => total !== null);
    const minimum = Math.min(0, ...plottedCounts);
    const maximum = Math.max(1, ...totals, ...plottedCounts);
    const step = Math.max(1, Math.ceil((maximum - minimum) / 5));
    const yMin = Math.floor(minimum / step) * step;
    const yMax = Math.ceil(maximum / step) * step;
    const xMax = Math.max(experiment.durationMinutes, 1);
    const x = (minute) => plot.left + minute / xMax * (plot.right - plot.left);
    const y = (count) => plot.bottom - (count - yMin) / (yMax - yMin) * (plot.bottom - plot.top);
    context.font = "15px sans-serif";
    context.lineWidth = 1;
    context.textAlign = "right";
    for (let tick = yMin; tick <= yMax; tick += step) {
        const position = y(tick);
        context.strokeStyle = "#dce5df";
        context.beginPath();
        context.moveTo(plot.left, position);
        context.lineTo(plot.right, position);
        context.stroke();
        context.fillStyle = "#45554d";
        context.fillText(String(tick), plot.left - 12, position + 5);
    }
    context.textAlign = "center";
    for (let tick = 0; tick <= 5; tick++) {
        const minute = xMax * tick / 5;
        context.fillStyle = "#45554d";
        context.fillText(Number.isInteger(minute) ? String(minute) : minute.toFixed(1), x(minute), plot.bottom + 27);
    }
    context.fillStyle = "#17211d";
    context.font = "bold 16px sans-serif";
    context.fillText("Time (minutes)", (plot.left + plot.right) / 2, plot.bottom + 58);
    context.save();
    context.translate(23, (plot.top + plot.bottom) / 2);
    context.rotate(-Math.PI / 2);
    context.fillText("Mosquito count", 0, 0);
    context.restore();
    if (options.showAverages) {
        for (const summary of summaries) {
            if (summary.points.length < 2)
                continue;
            context.fillStyle = summary.color;
            context.globalAlpha = 0.14;
            context.beginPath();
            summary.points.forEach((point, index) => {
                if (index === 0)
                    context.moveTo(x(point.minute), y(point.maximum));
                else
                    context.lineTo(x(point.minute), y(point.maximum));
            });
            [...summary.points].reverse().forEach((point) => context.lineTo(x(point.minute), y(point.minimum)));
            context.closePath();
            context.fill();
            context.globalAlpha = 1;
        }
    }
    for (const item of series) {
        context.strokeStyle = item.color;
        context.fillStyle = item.color;
        context.lineWidth = 2;
        context.setLineDash(item.dash);
        context.beginPath();
        item.points.forEach((point, index) => {
            if (index === 0)
                context.moveTo(x(point.minute), y(point.count));
            else
                context.lineTo(x(point.minute), y(point.count));
        });
        context.stroke();
        context.setLineDash([]);
        for (const point of item.points)
            drawMarker(context, x(point.minute), y(point.count), item.region);
    }
    if (options.showAverages) {
        for (const summary of summaries) {
            context.strokeStyle = summary.color;
            context.fillStyle = summary.color;
            context.lineWidth = 4;
            context.setLineDash(summary.region === "floor" ? [] : [12, 6]);
            context.beginPath();
            summary.points.forEach((point, index) => {
                if (index === 0)
                    context.moveTo(x(point.minute), y(point.average));
                else
                    context.lineTo(x(point.minute), y(point.average));
            });
            context.stroke();
            context.setLineDash([]);
            if (summary.points.length === 1) {
                drawMarker(context, x(summary.points[0].minute), y(summary.points[0].average), summary.region);
            }
        }
    }
    context.textAlign = "left";
    context.font = "16px sans-serif";
    let rowTop = 665 + titleOffset;
    for (let index = 0; index < legendEntries.length; index++) {
        const entry = legendEntries[index];
        const columnLeft = plot.left + (index % 2) * 520;
        context.strokeStyle = entry.color;
        context.fillStyle = entry.color;
        context.lineWidth = entry.average ? 4 : 2;
        context.setLineDash(entry.dash);
        context.beginPath();
        context.moveTo(columnLeft, rowTop);
        context.lineTo(columnLeft + 36, rowTop);
        context.stroke();
        context.setLineDash([]);
        drawMarker(context, columnLeft + 18, rowTop, entry.region);
        context.fillStyle = "#17211d";
        legendLines[index].forEach((line, lineIndex) => context.fillText(line, columnLeft + 46, rowTop + 5 + lineIndex * 22, 460));
        if (index % 2 === 1)
            rowTop += legendRowHeights[Math.floor(index / 2)];
    }
}
function drawMarker(context, x, y, region) {
    context.save();
    context.lineWidth = 2;
    if (region === "floor") {
        context.beginPath();
        context.arc(x, y, 5, 0, Math.PI * 2);
        context.stroke();
    }
    else {
        context.fillRect(x - 3, y - 3, 6, 6);
    }
    context.restore();
}
