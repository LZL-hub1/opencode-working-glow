"use strict"

const assert = require("assert")
const { test } = require("./harness")
const { load } = require("./mock")

const T = load().mod.__test

test("父 + 子代理 busy：bands 按根去重（根数 1，会话数 2）", function () {
  const list = [
    { id: "root", status: "busy" },
    { id: "child", parentID: "root", status: "busy" },
  ]
  const c = T.aggregateSessions(list)
  assert.strictEqual(c.busySessionCount, 2)
  assert.strictEqual(c.busyRootCount, 1)
  assert.strictEqual(c.activeCount, 2)
})

test("多个独立根会话 busy：根数随根增加", function () {
  const list = [
    { id: "r1", status: "busy" },
    { id: "r2", status: "busy" },
    { id: "c2", parentID: "r2", status: "busy" },
  ]
  const c = T.aggregateSessions(list)
  assert.strictEqual(c.busyRootCount, 2)
  assert.strictEqual(c.busySessionCount, 3)
})

test("子代理等待权限：alertCount 覆盖子会话，且父 busy 仍算一个根", function () {
  const list = [
    { id: "root", status: "busy" },
    { id: "child", parentID: "root", status: "waiting-permission" },
  ]
  const c = T.aggregateSessions(list)
  assert.strictEqual(c.alertCount, 1)
  assert.strictEqual(c.busyRootCount, 1)
  assert.ok(c.activeCount >= 2)
})

test("子代理等待提问：questionCount 覆盖子会话", function () {
  const list = [{ id: "root", status: "busy" }, { id: "child", parentID: "root", status: "waiting-question" }]
  const c = T.aggregateSessions(list)
  assert.strictEqual(c.questionCount, 1)
})

test("后台会话（无 parentID）当作独立根", function () {
  const list = [{ id: "a", status: "busy" }, { id: "b", status: "busy" }]
  const c = T.aggregateSessions(list)
  assert.strictEqual(c.busyRootCount, 2)
})

test("缺少 parentID 字段时降级为逐条计数（根数=会话数）", function () {
  const list = [{ id: "x", busy: true }, { id: "y", busy: true }, { id: "z", busy: true }]
  const c = T.aggregateSessions(list)
  assert.strictEqual(c.busySessionCount, 3)
  assert.strictEqual(c.busyRootCount, 3)
})

test("idle / error 不计入活跃", function () {
  const list = [{ id: "r1", status: "idle" }, { id: "r2", status: "error" }, { id: "r3", status: "" }]
  const c = T.aggregateSessions(list)
  assert.strictEqual(c.activeCount, 0)
  assert.strictEqual(c.busyRootCount, 0)
})

test("空 / 非法输入安全", function () {
  assert.strictEqual(T.aggregateSessions([]).activeCount, 0)
  assert.strictEqual(T.aggregateSessions(null).activeCount, 0)
  assert.strictEqual(T.aggregateSessions([null, undefined]).activeCount, 0)
})

test("兼容旧字段 parentId / parent_id：仍按根会话去重", function () {
  const a = T.aggregateSessions([
    { id: "root", status: "busy" },
    { id: "child", parentId: "root", status: "busy" },
    { id: "grand", parent_id: "child", status: "busy" },
  ])
  assert.strictEqual(a.busySessionCount, 3)
  assert.strictEqual(a.busyRootCount, 1)
})