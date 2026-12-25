FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm config set registry https://registry.npmmirror.com && npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# IP 归属地离线库与纯 JS 读取器：仅用于容器内 node 服务，不进前端 bundle
ARG IP2REGION_DATA_URL=https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data
RUN apk add --no-cache curl \
 && npm install --no-audit --no-fund --prefix /app/ipgeo ip2region@4.0.1 \
 && mkdir -p /app/ipgeo-data \
 && curl -fsSL -o /app/ipgeo-data/ip2region_v4.xdb "${IP2REGION_DATA_URL}/ip2region_v4.xdb" \
 && curl -fsSL -o /app/ipgeo-data/ip2region_v6.xdb "${IP2REGION_DATA_URL}/ip2region_v6.xdb" \
 && test "$(wc -c < /app/ipgeo-data/ip2region_v4.xdb)" -eq 11124956 \
 && test "$(wc -c < /app/ipgeo-data/ip2region_v6.xdb)" -eq 37283723

FROM nginx:alpine
# worker 以 root 运行，才能对挂载进来的数据目录执行 WebDAV PUT 写入
RUN sed -i -E 's/^user\s+nginx;/user root;/' /etc/nginx/nginx.conf
# 补充 iOS 常见媒体类型：默认 mime.types 不认识 .quicktime/.aac/.heic，
# 会被当作 application/octet-stream 返回，手机浏览器就不播放已上传的视频
RUN sed -i 's|^}|    video/quicktime                                  quicktime;\n    audio/aac                                        aac;\n    image/heic                                       heic;\n    image/heif                                       heif;\n}|' /etc/nginx/mime.types
# 家谱数据挂载点：docker run -v /hdd/share/yiranji:/data:rw
RUN mkdir -p /data
# 媒体转码服务：手机拍的 HEVC 视频 / ALAC 音频 / HEIC 照片浏览器普遍放不了，
# 容器内自带 ffmpeg + libheif + node：视频统一压成 H.264/AAC 的 MP4，音频转 M4A，照片转 JPEG（不改动宿主机）
RUN sed -i 's|dl-cdn.alpinelinux.org|mirrors.aliyun.com|g' /etc/apk/repositories && apk add --no-cache ffmpeg nodejs libheif-tools libheif-jpeg libheif-libde265
COPY scripts/media-api.mjs /usr/local/bin/media-api.mjs
COPY scripts/docker-start.sh /usr/local/bin/docker-start.sh
# 离线地址库（Apache-2.0）与读取器放进 node 的模块搜索路径，供 /usr/local/bin/media-api.mjs 引用
COPY --from=build /app/ipgeo-data /usr/local/share/ip2region
COPY --from=build /app/ipgeo/node_modules/ip2region /usr/local/node_modules/ip2region
RUN chmod +x /usr/local/bin/docker-start.sh
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=60s --timeout=3s --start-period=5s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
CMD ["/usr/local/bin/docker-start.sh"]
