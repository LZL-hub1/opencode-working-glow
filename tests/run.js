"use strict"

// 测试入口：加载全部用例后汇总。node tests/run.js

require("./color.test")
require("./aggregate.test")
require("./store-loop.test")
require("./i18n.test")
require("./render.test")

const { summary } = require("./harness")
const ok = summary()
process.exit(ok ? 0 : 1)