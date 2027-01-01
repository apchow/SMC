// A stateless server (Vercel) keeps no runs, so the browser remembers its own visitor's surveys.
const SurveyHistory = {
  on: false,
  key: 'smc-runs',
  max: 50,
  read() {
    try {
      const runs = JSON.parse(localStorage.getItem(this.key)) || [];
      return runs.filter(r => r && r.id && r.created && r.metrics?.map && r.metrics?.run);
    } catch { return []; }
  },
  /** Fill in the answer of /api/runs when the server leaves the history to the browser. */
  apply(list) {
    this.on = !!list.browser_history;
    return this.on ? {...list, runs: this.read()} : list;
  },
  save(run) {
    if (!this.on) return;
    const {stops, rmse, scene, maps, irrigation_plan, valve_schedule, debrief, ...row} = run;
    const runs = [row, ...this.read().filter(r => r.id !== row.id)].slice(0, this.max);
    try { localStorage.setItem(this.key, JSON.stringify(runs)); } catch { /* storage is off or full */ }
  },
};
