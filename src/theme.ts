import { theme as antdTheme } from 'ant-design-vue'

const font = "'IBM Plex Sans','PingFang SC','Hiragino Sans GB','Microsoft YaHei','Noto Sans CJK SC',system-ui,sans-serif"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildTheme(dark: boolean): any {
  const c = dark
    ? {
        primary: '#19A6BC',
        primaryText: '#2ED3E6',
        bg: '#0F1F35',
        surface: '#162A45',
        elevated: '#1A3150',
        s2: '#1B3352',
        s3: '#234064',
        line: '#2B4A6D',
        line2: '#3B638E',
        text: '#F3F8FC',
        muted: '#A8BFD4',
        ok: '#38D399',
        warn: '#F5B84B',
        err: '#F26B6B',
      }
    : {
        /* 雾银岩灰 · 工业浅色方案（非刺眼纯白，冷岩灰画布 + 暖瓷白面板 + 深青蓝主色） */
        primary: '#0D8A9E',
        primaryText: '#0A6E7F',
        bg: '#EAF0F6',
        surface: '#F9FBFD',
        elevated: '#FFFFFF',
        s2: '#EFF4F9',
        s3: '#E2EAF2',
        line: '#D1DCE8',
        line2: '#B7C6D7',
        text: '#15283E',
        muted: '#586D86',
        ok: '#15885A',
        warn: '#C87D0A',
        err: '#D43833',
      }
  return {
    algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: c.primary,
      colorSuccess: c.ok,
      colorWarning: c.warn,
      colorError: c.err,
      colorInfo: c.primary,
      colorBgBase: c.surface,
      colorBgLayout: c.bg,
      colorBgContainer: c.surface,
      colorBgElevated: c.elevated,
      colorTextBase: c.text,
      colorText: c.text,
      colorTextSecondary: c.muted,
      colorBorder: c.line2,
      colorBorderSecondary: c.line,
      colorFillAlter: c.s2,
      colorFillSecondary: c.s3,
      borderRadius: 6,
      borderRadiusLG: 8,
      borderRadiusSM: 4,
      fontFamily: font,
      colorPrimaryText: c.primaryText,
      fontSize: 14,
      controlHeight: 36,
      wireframe: false,
      motionDurationMid: '0.15s',
    },
    components: {
      Table: {
        headerBg: c.s2,
        headerColor: c.muted,
        headerSplitColor: 'transparent',
        rowHoverBg: c.s2,
        cellPaddingBlock: 13,
        cellPaddingInline: 16,
        borderColor: c.line,
      },
      Card: { borderRadiusLG: 8, headerFontSize: 15 },
      Button: {
        fontWeight: 500,
        borderRadius: 6,
        borderRadiusSM: 5,
        primaryShadow: 'none',
        defaultShadow: 'none',
        dangerShadow: 'none',
      },
      Modal: { borderRadiusLG: 10 },
      Drawer: { borderRadiusLG: 0 },
      Tabs: { horizontalMargin: '0', titleFontSize: 13.5 },
      Segmented: { trackBg: c.s3, itemSelectedBg: c.elevated },
      Progress: { remainingColor: c.s3 },
      Steps: { iconSize: 26 },
    },
  }
}
