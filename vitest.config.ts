import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 60_000,
    // 固定测试时区，保证日期时间格式化断言在不同主机上一致
    env: { TZ: 'Asia/Shanghai' },
  },
})
