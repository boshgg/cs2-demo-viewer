# Viewer 发布约定

每次发布新版 Viewer 时，将同一提交构建的网页版同步部署到 https://boshgg.com/viewer/ 。网站部署属于本次发布，无需另行提醒。沿用现有服务配置、服务器录像目录和解析缓存。

部署后核对 `https://boshgg.com/viewer/api/health` 返回的版本与 `RELEASE_VERSION` 一致，并从个人网站首页的「Demo 复盘」入口打开 Viewer。向用户报告已验证的线上版本和访问链接。部署或验证失败时，说明网站当前版本及尚待完成的步骤。
