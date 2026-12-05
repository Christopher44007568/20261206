// Thin client for the Go data simulator used during local integration.
// All calls fail soft: when the simulator is unreachable the orchestrator
// keeps working purely on local storage.

export class SimulatorClient {
  constructor(baseUrl = "") {
    this.baseUrl = baseUrl;
  }

  async _request(path, options = {}) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const error = new Error(body.error || `HTTP ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return response.json();
  }

  getManifest() {
    return this._request("/api/manifest");
  }

  getDrafts() {
    return this._request("/api/drafts");
  }

  saveDraft(draft) {
    return this._request("/api/drafts", {
      method: "POST",
      body: JSON.stringify(draft),
    });
  }

  sync(serverVersion) {
    return this._request("/api/sync", {
      method: "POST",
      body: JSON.stringify({ serverVersion }),
    });
  }

  writeBack(result) {
    return this._request("/api/write-back", {
      method: "POST",
      body: JSON.stringify(result),
    });
  }

  armEmptySample() {
    return this._request("/api/scenarios/empty-sample", { method: "POST" });
  }

  bumpVersion(version) {
    return this._request(`/api/scenarios/version-bump?version=${version}`, {
      method: "POST",
    });
  }
}
