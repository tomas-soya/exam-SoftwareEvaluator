# 软件评测师

由 exam-kit 0.2.2 创建。初始内容为合成示例，请按本考试准入规则替换。

需要 Node.js 22.17+；运行 `npm start`，打开 http://127.0.0.1:3132。无需安装依赖。

`npm test` 使用内存数据库；`npm run verify` 校验题库与材料；`npm run materials` 更新汇总。

配置、bank/、materials/、adapters/ 中的考试规则归项目维护。核心以 kit.lock.json 固定版本与文件哈希。

学习记录位于 data/app.db，仅限本地；AI 接口当前不接入界面。内容来源与分发范围见 CONTENT_NOTICE.md。
