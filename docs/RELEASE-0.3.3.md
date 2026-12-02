# 张良 / Zhang Liang 0.3.3

- 将 npm 发布与 GitHub Release 拆为两个部署任务，分别对应 `npm-release` 和 `dsh-code-auto-debuger-release`。
- GitHub Release 仅在 npm 包验证成功后发布，并使用同一份 CI 安装包。仅 GitHub Release 失败时可重跑失败作业，不重复上传 npm。
- 本次仅调整发布流程，插件功能不变。

详见[发布说明](<releasing.md>)。
