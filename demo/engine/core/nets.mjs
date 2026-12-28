// ONNX Runtime sessions of the two networks. The runtime is passed in, so the same code runs in the page and in Node.
export class Net {
  constructor(ort, session) { this.ort = ort; this.session = session; this.ms = 0; this.calls = 0; }

  /** graph, weights: Uint8Array. The graph refers to its weights as `weightsName`. */
  static async create(ort, graph, weights, weightsName, provider) {
    const session = await ort.InferenceSession.create(graph, {
      executionProviders: [provider], graphOptimizationLevel: 'all', externalData: [{ path: weightsName, data: weights }], logSeverityLevel: 3,
    });
    return new Net(ort, session);
  }

  /** inputs {name: [type, data, dims]} -> the x0 output as Float32Array. */
  async run(inputs) {
    const feeds = {}, t0 = performance.now();
    for (const k in inputs) feeds[k] = new this.ort.Tensor(...inputs[k]);
    const { x0 } = await this.session.run(feeds);
    const y = await x0.getData();
    x0.dispose();
    this.ms += performance.now() - t0; this.calls++;
    return y;
  }
}
