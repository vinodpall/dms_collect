import { defineStore } from 'pinia'
import { ref } from 'vue'
import { SCEN, type BadgeKind, type ScenKey } from '@/constants'

export type DsStatus = 'published' | 'review' | 'draft' | 'raw'
export interface Dataset {
  id: string
  name: string
  ver: string
  scen: ScenKey
  spec: string
  count: number
  size: number
  quality: number
  status: DsStatus
  tags: string[]
  updated: string
  owner: string
}

export const DS_ST: Record<DsStatus, [BadgeKind, string]> = {
  published: ['good', '已发布'],
  review: ['warn', '待审核'],
  draft: ['', '草稿'],
  raw: ['info', '原始数据包 (Raw)'],
}

export const useDatasets = defineStore('datasets', () => {
  const list = ref<Dataset[]>([])
  const byId = (id: string) => list.value.find((d) => d.id === id)

  function create(name: string, scen: ScenKey, owner: string): Dataset {
    const maxNum = list.value.reduce((acc, d) => {
      const n = parseInt(d.id.replace(/\D+/g, ''), 10)
      return Number.isFinite(n) && n > acc ? n : acc
    }, 0)
    const id = 'DS-' + String(maxNum + 1).padStart(3, '0')
    const d: Dataset = {
      id,
      name,
      ver: 'v0.1',
      scen,
      spec: 'mix',
      count: 0,
      size: 0,
      quality: 0,
      status: 'draft',
      tags: [SCEN[scen]?.short || '数据'],
      updated: '刚刚',
      owner,
    }
    list.value.unshift(d)
    return d
  }

  return { list, byId, create }
})
