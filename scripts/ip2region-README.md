# IP 地址库手动更新说明

本目录在 Week 容器内为 `/ipgeo`（可选挂载到宿主机，例如 `-v <宿主机目录>:/ipgeo`），
存放 ip2region 双栈离线地址库（Apache-2.0），用于查询操作日志里的登录 IP 归属地，
默认完全离线，不会把 IP 发送给第三方服务。

## 目录里的文件

- `ip2region_v4.xdb`：IPv4 地址库
- `ip2region_v6.xdb`：IPv6 地址库
- `README.md`：本说明。首次启动自动生成，你可以自由修改，容器不会覆盖。

## 如何手动更新

1. 从官方仓库下载最新版的 `ip2region_v4.xdb` 和 `ip2region_v6.xdb`：
   - 网页下载：https://github.com/lionsoul2014/ip2region/tree/master/data
   - 或在宿主机执行（需安装 curl）：

     ```sh
     curl -fL -o ip2region_v4.xdb.new https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v4.xdb && mv -f ip2region_v4.xdb.new ip2region_v4.xdb
     curl -fL -o ip2region_v6.xdb.new https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v6.xdb && mv -f ip2region_v6.xdb.new ip2region_v6.xdb
     ```

2. 把文件放到本目录并**覆盖原文件**，务必保持文件名不变（不要改后缀、不要解压成别的名字）。
   建议像上面这样先下载到 `.new` 临时文件再 `mv -f` 原子替换，避免容器读到写了一半的文件。

3. 容器每分钟检查一次本目录，发现文件变化会自动重新加载，通常 1 分钟内生效；
   也可以执行 `docker restart week` 立即生效。

## 注意事项

- 程序**不再自动联网更新**地址库。镜像内置的压缩种子只在容器启动时补齐缺失文件，
  运行期间不会再写入本目录，也不会覆盖你手动放入的文件；更新完全由你决定。
  如需恢复内置种子，删除对应 xdb 后重启容器即可。
- 两个文件都需要能被容器读取，宿主机权限建议 `644`。
- 只更新其中一个也可以，另一个继续沿用现有文件；某个文件缺失时对应 IP 族的归属地为空。
- 更新后可用 `docker logs week` 查看 `ip2region ready: 4/6` 确认加载成功
  （`4` 表示 IPv4 库已加载，`6` 表示 IPv6 库已加载）。
- 归属地精度由 ip2region 上游数据决定；需要更高精度时可自行替换兼容的 xdb 文件。
- 老版本自动更新留下的 `.part`、`.part.etag`、`.headers`、`*.meta.json` 等临时文件已不再使用，可删除。

## 可选：接入在线查询（提高 IPv6 精度）

ip2region 的 IPv6 数据按运营商地址段落库，部分移动 IPv6 段只能定位到省级或骨干注册地。
若你希望更精细的地市归属，可自行配置一个在线查询服务；**默认关闭，镜像不内置任何第三方地址或数据**。

在 `docker run` 中加环境变量（URL 模板必须包含 `{ip}` 占位符）：

```sh
-e YRJ_IP_GEO_ONLINE_URL='https://your-provider.example/geo?ip={ip}'
-e YRJ_IP_GEO_ONLINE_MODE='fallback'
```

- `YRJ_IP_GEO_ONLINE_MODE=fallback`（默认）：本地库查不到时才请求在线服务；改为 `prefer` 则优先在线、失败回退本地。
- 仅会把**合法公网 IP** 发送给该服务，内网/回环/保留地址不外发；单次请求超时 3 秒，失败自动回退本地结果，结果缓存 10 分钟以节省配额。
- 返回的 JSON 需包含 `country`/`province`/`city`（或 `country_code`/`region`/`regionName`/`stateProv`/`city_name` 等常见字段），支持 `{ "code": 200, "data": { ... } }` 包装。
- 启用前请自行确认所选数据源的服务条款、调用频率限制与隐私政策；本项目不对第三方接口的可用性与数据授权负责。
