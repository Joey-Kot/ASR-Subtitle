class TabReader extends AudioWorkletProcessor {
  constructor() {
    super()
    this.free = []
    this.allocated = 0
    this.running = false
    this.port.onmessage = ({ data }) => {
      if (data === 'finish') {
        this.running = false
        this.link?.postMessage('finish')
        return
      }
      this.link = data
      this.link.onmessage = ({ data }) => this.free.push(data)
      this.running = true
      this.port.postMessage('ready')
    }
  }
  process([input]) {
    if (!this.running || !input?.length || !input[0].length) return true
    const c = input.length,
      n = input[0].length
    let buffer = this.free.pop()
    if (!buffer) {
      if (this.allocated >= 24) return true
      this.allocated++
    }
    if (buffer?.byteLength !== n * c * 4) buffer = new ArrayBuffer(n * c * 4)
    const samples = new Float32Array(buffer)
    for (let j = 0; j < c; j++) for (let i = 0; i < n; i++) samples[i * c + j] = input[j][i]
    this.link.postMessage({ buffer, start: currentFrame }, [buffer])
    return true
  }
}
registerProcessor('tab-reader', TabReader)
