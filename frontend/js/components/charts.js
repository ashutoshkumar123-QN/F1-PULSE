/**
 * F1 PULSE — Chart.js theme and factory helpers.
 * Pages call these instead of configuring Chart.js directly so every chart
 * shares the same grid, fonts, tooltips, crosshair and motion behaviour.
 */
import { prefersReducedMotion } from '../utils.js';

const C = { text: '#9ca3af', grid: 'rgba(255,255,255,0.055)', tooltipBg: '#17191e', border: '#383d47' };
const registry = new WeakMap();

/** Vertical hover line on line charts */
const crosshair = {
  id: 'crosshair',
  afterDatasetsDraw(chart) {
    const a = chart.tooltip?.getActiveElements?.();
    if (!a?.length || chart.config.type !== 'line') return;
    const { ctx, chartArea: { top, bottom } } = chart;
    ctx.save(); ctx.beginPath(); ctx.moveTo(a[0].element.x, top); ctx.lineTo(a[0].element.x, bottom);
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.setLineDash([3, 3]); ctx.stroke(); ctx.restore();
  },
};

export function setupCharts() {
  const Chart = window.Chart;
  if (!Chart || Chart.__f1) return;
  Chart.__f1 = true;
  Chart.register(crosshair);
  Chart.defaults.font.family = '"Inter", system-ui, sans-serif';
  Chart.defaults.font.size = 11;
  Chart.defaults.color = C.text;
  Chart.defaults.borderColor = C.grid;
  Chart.defaults.plugins.legend.display = false;
  Chart.defaults.plugins.tooltip.backgroundColor = C.tooltipBg;
  Chart.defaults.plugins.tooltip.borderColor = C.border;
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.titleColor = '#f5f5f5';
  Chart.defaults.plugins.tooltip.bodyColor = '#d1d5db';
  Chart.defaults.plugins.tooltip.titleFont = { family: '"Space Grotesk", sans-serif', weight: '600', size: 12 };
  Chart.defaults.plugins.tooltip.bodyFont = { family: '"JetBrains Mono", monospace', size: 11 };
  Chart.defaults.plugins.tooltip.boxPadding = 4;
  Chart.defaults.plugins.tooltip.cornerRadius = 6;
  Chart.defaults.plugins.tooltip.usePointStyle = true;
}

/** Lighten a hex colour; used when two drivers share a team colour. */
export const tint = (hex, amt = 0.5) => {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.round(v + (255 - v) * amt);
  return `#${[n >> 16, (n >> 8) & 255, n & 255].map((v) => ch(v).toString(16).padStart(2, '0')).join('')}`;
};

/** Returns [styleA, styleB]; if both share a colour the second becomes a lighter dashed series. */
export function pairStyles(colorA, colorB) {
  return [{ color: colorA, dash: [] }, colorA.toLowerCase() === colorB.toLowerCase() ? { color: tint(colorB, 0.55), dash: [6, 4] } : { color: colorB, dash: [] }];
}

const axis = (extra = {}) => ({
  grid: { color: C.grid, drawTicks: false }, border: { display: false },
  ticks: { color: C.text, padding: 8, maxTicksLimit: 7 }, ...extra,
});

export function baseOptions(overrides = {}) {
  const motion = !prefersReducedMotion();
  return {
    responsive: true, maintainAspectRatio: false,
    animation: motion ? { duration: 800, easing: 'easeOutQuart' } : false,
    interaction: { mode: 'index', intersect: false },
    layout: { padding: { top: 6, right: 6 } },
    scales: { x: axis({ grid: { display: false, drawTicks: false } }), y: axis() },
    ...overrides,
  };
}

/** Create (or replace) a chart on a canvas. */
export function makeChart(canvas, config) {
  setupCharts();
  registry.get(canvas)?.destroy();
  const chart = new window.Chart(canvas, config);
  registry.set(canvas, chart);
  return chart;
}

export function lineChart(canvas, { labels, datasets, options = {} }) {
  return makeChart(canvas, {
    type: 'line',
    data: { labels, datasets: datasets.map((d) => ({ borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHoverBorderWidth: 2, pointHoverBorderColor: '#1d2027', tension: 0.25, spanGaps: false, ...d, pointHoverBackgroundColor: d.borderColor })) },
    options: baseOptions(options),
  });
}

export function barChart(canvas, { labels, datasets, options = {}, horizontal = false }) {
  return makeChart(canvas, {
    type: 'bar',
    data: { labels, datasets: datasets.map((d) => ({ borderRadius: 4, borderSkipped: false, ...d })) },
    options: baseOptions({ indexAxis: horizontal ? 'y' : 'x', ...options }),
  });
}

export const chartAxis = axis;
