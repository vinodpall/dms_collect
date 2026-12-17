// 独立样例快照。磁盘容量使用十进制 GB，趋势按从早到晚的顺序每分钟采样。
export interface StorageDisk {
  kind: 'HDD' | 'SSD'
  totalGB: number
  dailyGrowthGB: number
  temperature: number
  smart: '正常' | '异常' | '未知'
  folders: { label: string; path: string; sizeGB: number }[]
}

export interface StorageServer {
  name: string
  role: string
  online: boolean
  uptime: string
  disks: StorageDisk[]
  metrics: {
    cpu: number[]
    cpuTemperature: number
    memoryGB: number[]
    totalMemoryGB: number
    diskMBps: number[]
    readMBps: number
    networkMBps: number[]
    inboundMBps: number
  }
}

export const snapshotTime = '14:32'
export const servers: StorageServer[] = [
  {
    name: 'Server-01', role: '采集主机', online: true, uptime: '36 天 8 小时',
    disks: [
      {
        kind: 'HDD', totalGB: 10000, temperature: 36, smart: '正常', dailyGrowthGB: 86,
        folders: [
          { label: '采集数据', path: '/data/episodes', sizeGB: 5680 },
          { label: '上传暂存', path: '/data/incoming', sizeGB: 480 },
          { label: '导出文件', path: '/data/exports', sizeGB: 120 },
        ],
      },
      {
        kind: 'SSD', totalGB: 1000, temperature: 42, smart: '正常', dailyGrowthGB: 2,
        folders: [
          { label: '元数据库', path: '/var/lib/postgresql', sizeGB: 186 },
          { label: '处理缓存', path: '/cache', sizeGB: 128 },
          { label: '系统与日志', path: '/', sizeGB: 72 },
        ],
      },
    ],
    metrics: {
      cpu: [18,22,19,27,35,29,31,21,25,28,24,39,51,34,29,26,31,29,24,26,34,48,41,35,32,38,40,31,26,29,32],
      cpuTemperature: 52,
      memoryGB: [21,21,22,22,23,23,24,25,26,26,25,24,25,25,26,27,27,28,27,27,26,26,27,27,28,29,28,27,28,28,28],
      totalMemoryGB: 64,
      diskMBps: [38,42,35,52,63,47,45,41,53,59,84,63,54,52,68,95,123,76,64,58,67,60,75,96,72,62,58,46,68,87,82],
      readMBps: 68,
      networkMBps: [4,7,6,8,6,9,8,16,10,12,9,8,7,12,11,14,22,16,17,15,13,14,22,24,16,13,18,15,20,17,19],
      inboundMBps: 3,
    },
  },
  {
    name: 'Server-02', role: '算力与备份', online: true, uptime: '21 天 3 小时',
    disks: [
      {
        kind: 'HDD', totalGB: 10000, temperature: 39, smart: '正常', dailyGrowthGB: 104,
        folders: [
          { label: '采集数据备份', path: '/backup/episodes_mirror', sizeGB: 5610 },
          { label: '训练数据集', path: '/data/datasets', sizeGB: 2380 },
          { label: '数据库备份', path: '/backup/pg_dump', sizeGB: 450 },
        ],
      },
      {
        kind: 'SSD', totalGB: 1000, temperature: 45, smart: '正常', dailyGrowthGB: 3,
        folders: [
          { label: '训练缓存', path: '/cache/training', sizeGB: 384 },
          { label: '模型文件', path: '/models', sizeGB: 96 },
          { label: '系统与日志', path: '/', sizeGB: 78 },
        ],
      },
    ],
    metrics: {
      cpu: [29,28,35,41,38,45,57,63,54,47,48,52,64,61,54,62,68,74,69,65,51,54,57,49,47,56,64,72,63,58,61],
      cpuTemperature: 64,
      memoryGB: [31,34,35,36,37,35,33,36,37,40,41,41,39,38,38,37,39,41,40,39,38,39,40,41,43,44,45,44,43,42,42],
      totalMemoryGB: 64,
      diskMBps: [74,98,75,68,72,53,56,70,68,60,62,66,85,93,112,98,86,91,83,88,77,69,79,85,96,132,126,109,96,94,108],
      readMBps: 75,
      networkMBps: [9,14,12,8,12,13,17,13,14,11,10,12,9,15,13,14,17,19,18,17,15,17,23,26,23,16,18,21,19,18,22],
      inboundMBps: 18,
    },
  },
]

// 同一批跨机备份，在源端展示发送情况，在目标端展示接收情况。
export const backupTasks = [
  {
    id: 'database', name: '数据库备份', mode: '全量', source: 'Server-01', target: 'Server-02',
    path: '/backup/pg_dump', estimateGB: 15,
  },
  {
    id: 'episodes', name: '采集数据备份', mode: '增量', source: 'Server-01', target: 'Server-02',
    path: '/backup/episodes_mirror', estimateGB: 28.6,
  },
] as const

export type BackupTask = typeof backupTasks[number]
export type TaskId = BackupTask['id']

export interface BackupRecord {
  time: string
  trigger: '自动' | '手动'
  sizeGB: number
  duration: string
  result: '成功' | '失败'
  detail: string
}

export const sampleHistory: Record<TaskId, BackupRecord[]> = {
  database: [
    { time: '今天 02:08', trigger: '自动', sizeGB: 15, duration: '8 分钟', result: '成功', detail: '校验通过' },
    { time: '昨天 14:20', trigger: '手动', sizeGB: 14.9, duration: '7 分钟', result: '成功', detail: '校验通过' },
    { time: '昨天 02:01', trigger: '自动', sizeGB: 0, duration: '1 分钟', result: '失败', detail: '目标服务器连接超时' },
  ],
  episodes: [
    { time: '今天 14:12', trigger: '自动', sizeGB: 28.6, duration: '12 分钟', result: '成功', detail: '校验通过' },
    { time: '今天 13:10', trigger: '自动', sizeGB: 24.5, duration: '10 分钟', result: '成功', detail: '校验通过' },
    { time: '今天 12:08', trigger: '自动', sizeGB: 18.2, duration: '8 分钟', result: '成功', detail: '校验通过' },
  ],
}
