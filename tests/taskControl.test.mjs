// Node 22.18+，无需浏览器或真实设备。运行 node --test tests/taskControl.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { controlAllowed, captureKeys, savedRecording, saveMonitorState } from '../src/stores/taskControlState.ts'

const ready = {
  online: true, gateway_ok: true, control_enabled: true, motion_enabled: true,
  session_state: 'RUNNING', paused: false, recording: false, busy: false,
}
const context = { hasTask: true, recording: false, saving: false, uncertain: false }
const can = (action, monitor, ctx) => controlAllowed(action, { ...ready, ...monitor }, { ...context, ...ctx })
const ordinary = ['capture_start', 'capture_stop', 'pause', 'teleop_start', 'start_runtime', 'stop_runtime', 'start_vr', 'stop_vr']

test('准备和录制互斥，暂停时 RUNNING 不能放行录制', () => {
  const waiting = { session_state: 'IDLE', session_label: '遥操作中' }
  assert.ok(can('teleop_start', waiting))
  assert.ok(!can('capture_start', waiting))
  assert.ok(!can('teleop_start', { ...waiting, motion_enabled: false }))
  assert.ok(!can('teleop_start', { ...waiting, motion_enabled: undefined }))
  assert.ok(can('capture_start', { motion_enabled: false }))
  assert.ok(!can('teleop_start', ready))
  assert.ok(!can('capture_start', { paused: true }))
  assert.ok(!can('capture_start', { session_state: null }))
  assert.ok(!can('capture_start', ready, { hasTask: false }))
})

test('网关不可用不等同于控制程序离线，控制程序在线时禁止启停 VR', () => {
  for (const action of ['start_runtime', 'start_vr', 'stop_vr']) {
    assert.ok(!can(action, ready))
    assert.ok(can(action, { online: false }))
    assert.ok(!can(action, { online: false, gateway_ok: false }))
  }
  assert.ok(!can('capture_start', { gateway_ok: false }))
})

test('忙碌、结果未知、保存中和只读时锁住普通指令', () => {
  for (const action of ordinary) {
    assert.ok(!can(action, { busy: true, reported_age_s: 60, online: false }))
    assert.ok(!can(action, { busy: true }))
    assert.ok(!can(action, { control_enabled: false }))
    assert.ok(!can(action, {}, { uncertain: true }))
    assert.ok(!can(action, {}, { saving: true }))
    assert.ok(!can(action, { capture_state: 'SAVING' }))
  }
  assert.ok(!can('capture_stop', { recording: true, busy: true }))
  assert.ok(!can('capture_stop', { recording: true, control_enabled: false }))
})

test('录制中只可停止录制，未归属现场录制也可停止', () => {
  for (const action of ordinary) {
    assert.equal(can(action, { recording: true }), action === 'capture_stop')
  }
  assert.ok(can('capture_stop', { recording: true }, { hasTask: false }))
})

test('在线或回零时可直接强停，仍检查控制权限与网关', () => {
  assert.ok(can('kill_runtime', ready))
  assert.ok(can('kill_runtime', { online: false, busy: true }, { uncertain: true }))
  assert.ok(!can('kill_runtime', { control_enabled: false }))
  assert.ok(!can('kill_runtime', { gateway_ok: false }))
  assert.ok(!can('kill_runtime', { online: false }))
})

test('保存核对区分旧记录、其他任务、拷贝中和记录异常', () => {
  const old = { dir: 'old', task_id: 42, state: 'ready' }
  const before = captureKeys([old])
  assert.equal(savedRecording([{ ...old, state: 'imported' }], before, 42), undefined)
  const next = { dir: 'new', state: 'ready', task_id: 42 }
  assert.equal(savedRecording([old, next], before, 41), undefined)
  assert.equal(savedRecording([{ ...next, state: 'copying' }], before, 42), undefined)
  assert.equal(savedRecording([old, next], before, 42), next)
  assert.equal(savedRecording([{ ...next, state: 'missing' }], before, 42).state, 'missing')
  assert.equal(savedRecording([{ ...next, task_id: null }], before, null).dir, 'new')
})

test('核对保存时区分恢复录制、仍在保存和状态不明', () => {
  const active = { ...ready, recording: true }
  assert.equal(saveMonitorState(ready), 'stopped')
  assert.equal(saveMonitorState(active), 'recording')
  for (const state of ['SAVING', 'copying']) {
    assert.equal(saveMonitorState({ ...active, capture_state: state }), 'saving')
  }
  for (const m of [null, { ...active, online: false }, { ...active, busy: true },
    { ...active, gateway_ok: false }, { ...ready, recording: undefined }]) {
    assert.equal(saveMonitorState(m), 'unknown')
  }
})
