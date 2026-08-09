import Environment from "jest-environment-jsdom"
import { TextEncoder } from "util"
import { webcrypto } from "crypto"

class CustomTestEnvironment extends Environment {
  async setup() {
    await super.setup()
    if (typeof this.global.TextEncoder === "undefined") {
      this.global.TextEncoder = TextEncoder
    }
    if (typeof this.global.crypto === "undefined") {
      Object.defineProperty(this.global, "crypto", { value: webcrypto })
    }
  }
}

export default CustomTestEnvironment
