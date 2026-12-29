// Node 22+，无需浏览器或打包器。运行 node --test tests/teleopPreviewStatus.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isControlProcess,
  isHiddenPreviewProcess,
  previewPrograms,
  teleopSession, vrRunning,
} from '../src/components/tasks/previewStatus.ts'

test('隐藏预处理、标注服务和数据集导出服务（中英文标识均适用）', () => {
  const hidden = [
    { name: 'svc_a', label: '预处理', running: true },
    { name: 'svc_b', label: '标注服务', running: false },
    { name: 'svc_c', label: '数据集导出服务', running: true },
    { name: 'preprocess_worker', label: '后台任务', running: true },
    { name: 'pre_process', label: 'worker', running: false },
    { name: 'preproc', label: 'worker', running: false },
    { name: 'annotation_service', label: 'worker', running: true },
    { name: 'dataset_export', label: 'worker', running: false },
  ]
  for (const proc of hidden) {
    assert.equal(isHiddenPreviewProcess(proc), true, `expected hidden: ${proc.name}/${proc.label}`)
  }

  const kept = [
    { name: 'algo', label: '算法程序', running: true },
    { name: 'vr_voice', label: 'VR 与语音', running: false },
    { name: 'teleop_algo', label: '遥操作算法', running: true },
  ]
  for (const proc of kept) {
    assert.equal(isHiddenPreviewProcess(proc), false, `expected visible: ${proc.name}/${proc.label}`)
  }
})

test('识别并去重控制程序条目，同时保留算法和 VR 程序', () => {
  const controlProcs = [
    { name: 'runtime', label: 'runtime', running: true },
    { name: 'teleop_runtime', label: 'teleop', running: true },
    { name: 'control', label: 'ctl', running: false },
    { name: 'controller_service', label: 'ctl', running: true },
    { name: 'teleop_control_daemon', label: 'daemon', running: false },
    { name: 'custom_name', label: '控制程序', running: true },
    { name: 'other_name', label: '遥操作控制程序', running: false },
  ]
  for (const proc of controlProcs) {
    assert.equal(isControlProcess(proc), true, `expected control: ${proc.name}/${proc.label}`)
  }

  const nonControl = [
    { name: 'vr', label: 'VR', running: true },
    { name: 'vr_voice', label: 'VR 与语音', running: false },
    { name: 'algo', label: '算法程序', running: true },
    { name: 'algorithm', label: '算法', running: false },
    { name: 'teleop_algo', label: '遥操作算法', running: true },
    { name: 'voice_control', label: '语音控制', running: false },
  ]
  for (const proc of nonControl) {
    assert.equal(isControlProcess(proc), false, `expected non-control: ${proc.name}/${proc.label}`)
  }
})

test('状态文案仅显示在线、离线或网关异常，并安全去重重复程序项', () => {
  const processes = [
    { name: 'teleop_runtime', label: '控制程序', running: true, pid: 1001 },
    { name: 'preprocess', label: '预处理', running: true },
    { name: 'annotation', label: '标注服务', running: false },
    { name: 'export', label: '数据集导出服务', running: true },
    { name: 'teleop_algo', label: '算法程序', running: true, pid: 2048 },
    { name: 'teleop_algo', label: '算法程序重复', running: false },
    { name: 'vr_voice', label: 'VR 与语音', running: false },
  ]

  const onlineResult = previewPrograms({ online: true, gateway_ok: true }, processes)
  assert.deepEqual(onlineResult.control, {
    key: 'control',
    label: '控制程序',
    online: true,
    statusText: '在线',
  })
  assert.deepEqual(onlineResult.algorithms, [
    {
      key: 'teleop_algo',
      label: '算法程序',
      online: true,
      statusText: '在线',
      tooltip: 'teleop_algo · PID 2048',
    },
    {
      key: 'vr_voice',
      label: 'VR 与语音',
      online: false,
      statusText: '离线',
      tooltip: 'vr_voice',
    },
  ])

  const gatewayDown = previewPrograms({ online: false, gateway_ok: false }, [])
  assert.deepEqual(gatewayDown.control, {
    key: 'control',
    label: '控制程序',
    online: false,
    warn: true,
    statusText: '网关异常',
    tooltip: '平台消息网关异常，暂无法接收控制程序上报',
  })
  assert.deepEqual(gatewayDown.algorithms, [])

  const empty = previewPrograms(null, [])
  assert.deepEqual(empty.control, {
    key: 'control',
    label: '控制程序',
    online: false,
    statusText: '离线',
  })
  assert.deepEqual(empty.algorithms, [])
})

test('VR 开关只取明确的进程状态，缺失不能当作关闭', () => {
  assert.equal(vrRunning([{ name: 'vr_voice', running: true }]), true)
  assert.equal(vrRunning([{ name: 'vr', running: false }]), false)
  assert.equal(vrRunning([{ label: 'VR / 语音', running: true }]), true)
  assert.equal(vrRunning([{ name: 'runtime', running: true }]), undefined)
  assert.equal(vrRunning([{ name: 'vr' }]), undefined)
})

test('遥操作使用上报文案，暂停、回零和网关异常优先', () => {
  const m = { online: true, session_state: 'RUNNING', session_label: '遥操作中' }
  assert.deepEqual(teleopSession(m), { text: '遥操作中', kind: 'good' })
  assert.equal(teleopSession({ ...m, paused: true }).text, '已暂停')
  assert.equal(teleopSession({ ...m, online: false, busy: true }).text, '回零中')
  assert.equal(teleopSession({ ...m, online: false }).text, '未启动')
  assert.equal(teleopSession({ ...m, gateway_ok: false }).text, '未知')
})
