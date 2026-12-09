/**
 * F1 PULSE — Frontend Configuration
 */
export const API_BASE_URL = 'http://127.0.0.1:8000/api/v1';

export const CONFIG = {
  urls: {
    jolpica: 'https://api.jolpi.ca/ergast/f1',
    openf1: 'https://api.openf1.org/v1',
    openMeteo: 'https://api.open-meteo.com/v1/forecast',
    backend: API_BASE_URL,
  },
  timeoutMs: 12000,
  endpointTimeouts: {
    telemetryMs: 25000,
    seasonSummaryMs: 22000,
    weatherMs: 20000,
  },
  sampleLatencyMs: [280, 620],
};
