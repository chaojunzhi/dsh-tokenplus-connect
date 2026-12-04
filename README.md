# dsh-tokenplus-connect

DeepSeek Harness 插件。自动把 TokenPlus 的免费模型加入 `tokenplus` 路由，并把每个模型固定到最便宜的上游渠道；附带账户余额与用量趋势。

<p align="center">
  <img src="assets/settings.png" alt="设置页" width="460">
</p>

## 安装

```bash
npm install github:chaojunzhi/dsh-tokenplus-connect
```

重启 DSH，进入「设置 → TokenPlus」，填入 API Key。

## 使用

- 免费模型按 `refreshHours` 定时同步，也可在状态卡片点「立即刷新」。
- 模型表可改名称、上下文、价格上限、思考档位与上游，或删除、搜索加入。
- 余额与账单需要点「登录 TokenPlus」，登录窗口用完即关。

## 配置

可选配置写在 profile 的 `cordis.patch.yml` 中该插件条目的 `config:` 下：

| 键 | 默认 | 说明 |
|---|---|---|
| `autoAddFree` | `true` | 是否自动添加免费模型 |
| `refreshHours` | `2` | 自动刷新间隔（小时） |
| `freeLimit` | `20` | 单次自动添加的免费模型上限 |
| `probeTtlDays` | `7` | 思考档位探测结果缓存天数 |

也可用环境变量 `TOKENPLUS_API_KEY` 提供密钥，`TOKENPLUS_BROWSER` 指定浏览器路径。

## 许可证

GPL-3.0