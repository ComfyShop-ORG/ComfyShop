# Security · 安全问题报告

## 私下报告 · Private reports

优先使用 GitHub 仓库的 [Security 页面](https://github.com/ComfyShop-ORG/ComfyShop/security) 中的 **Report a vulnerability**。如果按钮不可用，请在 [Issues](https://github.com/ComfyShop-ORG/ComfyShop/issues/new) 仅留言「需要安全联系渠道」，等维护者提供私下沟通方式。请勿在公开 Issue、讨论、PR 或附件中披露细节、访问地址、原始日志或用户数据。

Use **Report a vulnerability** on the repository's [Security page](https://github.com/ComfyShop-ORG/ComfyShop/security) when available. If it is unavailable, open a minimal issue titled “Private security contact requested” and wait for a private channel. Keep details, hostnames, logs and personal data out of public posts and attachments.

私下提供受影响版本或提交、部署方式、所需角色、预期权限、实际影响和使用自有测试数据的最小复现。移除 Cookie、令牌、工作机密钥及个人路径。只在有授权的隔离环境中验证。发现他人数据时停止操作，说明影响范围即可。

Include the commit or version, deployment type, required role, expected access, observed impact and a minimal reproduction with your own data. Remove cookies, tokens, keys and personal paths. Test only in an isolated environment you control and stop if another person's data becomes visible.

## 修复范围 · Handling

维护者在当前开发分支复核报告，协调修复、回归验证和披露时间。发布说明记录受影响范围、修复版本和必要操作。旧快照没有独立维护分支。紧急处理时先限制受影响实例的访问范围，撤销已暴露的凭据，并保留脱敏的调查记录。

Maintainers triage against the current development line and coordinate fixes, regression tests and disclosure. Release notes should identify affected versions, fixes and required operator actions. Older snapshots have no separate maintenance branch. For an active incident, limit access, revoke exposed credentials and preserve sanitized records.
