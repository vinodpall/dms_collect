import test from 'node:test'
import assert from 'node:assert/strict'
import { previewSources, selectSource } from '../src/components/monitor/sources.ts'

const stations = [{ id: 1, name: '一号工位' }, { id: 2, name: '二号工位' }]
const monitor = { online: true, stream_url: '/head', gateway_ok: true }
const teleop = { station_id: null, task_code: 'T1', channels: [{ id: 'left', preview_url: '/left' }] }
const station = { station_id: 1, task_code: 'T2', channels: [{ id: 'top', preview_url: '/top' }] }

test('工位无画面时不回退到其他工位或全局遥操作', () => {
  assert.deepEqual(previewSources([teleop, station], stations, 2, monitor), [])
  const sources = previewSources([teleop, station], stations, 1, monitor)
  assert.equal(sources.length, 1)
  assert.equal(sources[0].label, stations[0].name)
  assert.equal(sources[0].stream, station)
  assert.equal(sources[0].teleop, false)
})

test('全局优先可看的遥操作推流，切换来源后按标识保留选择', () => {
  const initial = previewSources([station, teleop], stations, 'all', monitor)
  assert.equal(selectSource(initial, '').stream, teleop)
  const next = previewSources([teleop, station], stations, 'all', monitor)
  assert.equal(selectSource(next, initial[0].key).stream, station)
  assert.equal(selectSource(next, 'head').channels[0].preview_url, monitor.stream_url)
  assert.equal(selectSource(next, 'ended').stream, teleop)
})

test('无推流或通道没有预览地址时可查看独立头部画面，网关异常时不使用旧地址', () => {
  const noVideo = { ...teleop, channels: [{ id: 'force' }] }
  const sources = previewSources([noVideo], stations, 'all', monitor)
  assert.equal(selectSource(sources, '').key, 'head')
  assert.equal(selectSource(sources, sources[0].key).stream, noVideo)
  for (const m of [null, { ...monitor, online: false }, { ...monitor, gateway_ok: false }]) {
    assert.equal(selectSource(previewSources([], stations, 'all', m), ''), undefined)
  }
})
