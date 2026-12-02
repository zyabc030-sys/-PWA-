"""一键启动本地预览服务：同时支持电脑预览与同局域网手机访问。"""
import functools
import http.server
import os
import socket
import webbrowser

PORT = 8080
ROOT_DIR = os.path.dirname(os.path.abspath(__file__))


def get_lan_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


def main():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT_DIR)
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), handler)
    lan_ip = get_lan_ip()

    print("=" * 52)
    print("  墨卷小说阅读器 · 本地预览服务已启动")
    print(f"  电脑预览地址: http://localhost:{PORT}")
    print(f"  手机访问地址: http://{lan_ip}:{PORT}  (需同一 Wi-Fi)")
    print("  按 Ctrl+C 停止服务")
    print("=" * 52)

    webbrowser.open(f"http://localhost:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n预览服务已停止。")
        server.server_close()


if __name__ == "__main__":
    main()
