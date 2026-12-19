package com.messenger.cosmic;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.IDN;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Loopback-only HTTP CONNECT proxy that forwards HTTPS tunnels to a local
 * SOCKS5 endpoint. It does not inspect or modify TLS payloads.
 */
public final class Socks5HttpProxyBridge implements Closeable {
    private static final int MAX_HEADER_BYTES = 32768;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int SOCKS5_PORT = 1080;

    private final int socks5Port;
    private final ExecutorService workers = Executors.newFixedThreadPool(32);
    private final Set<Socket> activeSockets = ConcurrentHashMap.newKeySet();

    private volatile ServerSocket serverSocket;
    private volatile boolean running;

    public Socks5HttpProxyBridge() {
        this(SOCKS5_PORT);
    }

    public Socks5HttpProxyBridge(int socks5Port) {
        if (socks5Port < 1 || socks5Port > 65535) {
            throw new IllegalArgumentException("Invalid SOCKS5 port");
        }
        this.socks5Port = socks5Port;
    }

    public synchronized int start() throws IOException {
        if (running && serverSocket != null && !serverSocket.isClosed()) {
            return serverSocket.getLocalPort();
        }

        ServerSocket server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 64);
        serverSocket = server;
        running = true;
        workers.execute(this::acceptLoop);
        return server.getLocalPort();
    }

    public boolean isRunning() {
        ServerSocket server = serverSocket;
        return running && server != null && !server.isClosed();
    }

    private void acceptLoop() {
        while (running) {
            try {
                final Socket client = serverSocket.accept();
                try {
                    client.setTcpNoDelay(true);
                    activeSockets.add(client);
                    workers.execute(() -> handleClient(client));
                } catch (RuntimeException e) {
                    activeSockets.remove(client);
                    closeQuietly(client);
                    if (running) {
                        android.util.Log.w("SnichatProxy", "Local proxy worker unavailable", e);
                    }
                }
            } catch (IOException e) {
                if (running) {
                    android.util.Log.w("SnichatProxy", "Local proxy accept failed", e);
                }
            }
        }
    }

    private void handleClient(Socket client) {
        Socket upstream = null;
        try {
            client.setSoTimeout(CONNECT_TIMEOUT_MS);
            byte[] header = readHttpHeader(client.getInputStream());
            String requestLine = firstLine(header);
            ConnectTarget target = parseConnectTarget(requestLine);
            if (target == null) {
                writeHttpError(client, 405, "Only HTTPS CONNECT is supported");
                return;
            }

            upstream = new Socket();
            activeSockets.add(upstream);
            upstream.setTcpNoDelay(true);
            upstream.connect(
                    new InetSocketAddress(InetAddress.getByName("127.0.0.1"), socks5Port),
                    CONNECT_TIMEOUT_MS
            );
            upstream.setSoTimeout(CONNECT_TIMEOUT_MS);

            if (!openSocks5Tunnel(upstream, target.host, target.port)) {
                writeHttpError(client, 502, "Local SOCKS5 connection failed");
                return;
            }

            upstream.setSoTimeout(0);
            client.setSoTimeout(0);
            OutputStream clientOut = client.getOutputStream();
            clientOut.write(("HTTP/1.1 200 Connection Established\r\n"
                    + "Proxy-Agent: Snichat-Local-Proxy\r\n\r\n")
                    .getBytes(StandardCharsets.US_ASCII));
            clientOut.flush();

            Socket finalUpstream = upstream;
            Thread reverse = new Thread(
                    () -> copyStream(finalUpstream, client, true),
                    "snichat-proxy-reverse"
            );
            reverse.setDaemon(true);
            reverse.start();

            copyStream(client, upstream, true);
            try {
                reverse.join(1500);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        } catch (Exception e) {
            if (running) {
                android.util.Log.d("SnichatProxy", "Proxy connection closed: " + e.getMessage());
            }
            if (isSocketOpen(client)) {
                writeHttpError(client, 502, "Local proxy could not reach destination");
            }
        } finally {
            activeSockets.remove(client);
            closeQuietly(client);
            if (upstream != null) {
                activeSockets.remove(upstream);
                closeQuietly(upstream);
            }
        }
    }

    private static byte[] readHttpHeader(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        int matched = 0;
        while (output.size() < MAX_HEADER_BYTES) {
            int value = input.read();
            if (value < 0) {
                throw new IOException("Client closed before HTTP headers completed");
            }
            output.write(value);
            if ((matched == 0 || matched == 2) && value == '\r') {
                matched++;
            } else if ((matched == 1 || matched == 3) && value == '\n') {
                matched++;
                if (matched == 4) {
                    return output.toByteArray();
                }
            } else {
                matched = value == '\r' ? 1 : 0;
            }
        }
        throw new IOException("HTTP header is too large");
    }

    private static String firstLine(byte[] header) throws IOException {
        String text = new String(header, StandardCharsets.ISO_8859_1);
        int end = text.indexOf("\r\n");
        if (end <= 0) {
            throw new IOException("Invalid HTTP request line");
        }
        return text.substring(0, end);
    }

    private static ConnectTarget parseConnectTarget(String requestLine) {
        String[] parts = requestLine.split(" ", 3);
        if (parts.length != 3 || !"CONNECT".equalsIgnoreCase(parts[0])) {
            return null;
        }

        String authority = parts[1];
        String host;
        String portText;
        if (authority.startsWith("[")) {
            int closing = authority.indexOf(']');
            if (closing < 2 || closing + 1 >= authority.length()
                    || authority.charAt(closing + 1) != ':') {
                return null;
            }
            host = authority.substring(1, closing);
            portText = authority.substring(closing + 2);
        } else {
            int colon = authority.lastIndexOf(':');
            if (colon <= 0 || colon == authority.length() - 1) {
                return null;
            }
            host = authority.substring(0, colon);
            portText = authority.substring(colon + 1);
        }

        try {
            int port = Integer.parseInt(portText);
            if (port < 1 || port > 65535 || host.isEmpty()) {
                return null;
            }
            if (!host.contains(":")) {
                host = IDN.toASCII(host);
            }
            return new ConnectTarget(host, port);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static boolean openSocks5Tunnel(Socket socket, String host, int port) throws IOException {
        InputStream input = socket.getInputStream();
        OutputStream output = socket.getOutputStream();

        output.write(new byte[]{0x05, 0x01, 0x00});
        output.flush();
        byte[] greeting = readExactly(input, 2);
        if (greeting[0] != 0x05 || greeting[1] != 0x00) {
            return false;
        }

        ByteArrayOutputStream request = new ByteArrayOutputStream();
        if (host.indexOf(':') >= 0) {
            byte[] address = InetAddress.getByName(host).getAddress();
            if (address.length != 16) {
                return false;
            }
            request.write(new byte[]{0x05, 0x01, 0x00, 0x04});
            request.write(address);
        } else {
            byte[] hostBytes = host.getBytes(StandardCharsets.US_ASCII);
            if (hostBytes.length == 0 || hostBytes.length > 255) {
                return false;
            }
            request.write(new byte[]{0x05, 0x01, 0x00, 0x03, (byte) hostBytes.length});
            request.write(hostBytes);
        }
        request.write((port >>> 8) & 0xff);
        request.write(port & 0xff);
        output.write(request.toByteArray());
        output.flush();

        byte[] response = readExactly(input, 4);
        if (response[0] != 0x05 || response[1] != 0x00) {
            return false;
        }

        int addressLength;
        switch (response[3] & 0xff) {
            case 0x01:
                addressLength = 4;
                break;
            case 0x03:
                addressLength = readExactly(input, 1)[0] & 0xff;
                break;
            case 0x04:
                addressLength = 16;
                break;
            default:
                return false;
        }
        readExactly(input, addressLength + 2);
        return true;
    }

    private static byte[] readExactly(InputStream input, int length) throws IOException {
        byte[] result = new byte[length];
        int offset = 0;
        while (offset < length) {
            int count = input.read(result, offset, length - offset);
            if (count < 0) {
                throw new IOException("SOCKS5 server closed during handshake");
            }
            offset += count;
        }
        return result;
    }

    private static void copyStream(Socket source, Socket destination, boolean shutdownDestination) {
        try {
            InputStream input = source.getInputStream();
            OutputStream output = destination.getOutputStream();
            byte[] buffer = new byte[16384];
            int count;
            while ((count = input.read(buffer)) != -1) {
                output.write(buffer, 0, count);
                output.flush();
            }
        } catch (IOException ignored) {
        } finally {
            if (shutdownDestination) {
                try {
                    destination.shutdownOutput();
                } catch (IOException ignored) {
                }
            }
        }
    }

    private static void writeHttpError(Socket client, int status, String message) {
        try {
            byte[] body = message.getBytes(StandardCharsets.UTF_8);
            OutputStream output = client.getOutputStream();
            String header = "HTTP/1.1 " + status + " " + reason(status) + "\r\n"
                    + "Content-Type: text/plain; charset=utf-8\r\n"
                    + "Content-Length: " + body.length + "\r\n"
                    + "Connection: close\r\n\r\n";
            output.write(header.getBytes(StandardCharsets.US_ASCII));
            output.write(body);
            output.flush();
        } catch (IOException ignored) {
        }
    }

    private static String reason(int status) {
        switch (status) {
            case 405: return "Method Not Allowed";
            case 502: return "Bad Gateway";
            default: return "Proxy Error";
        }
    }

    private static boolean isSocketOpen(Socket socket) {
        return socket != null && !socket.isClosed() && socket.isConnected();
    }

    private static void closeQuietly(Socket socket) {
        if (socket != null) {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    @Override
    public synchronized void close() {
        running = false;
        ServerSocket server = serverSocket;
        serverSocket = null;
        if (server != null) {
            try {
                server.close();
            } catch (IOException ignored) {
            }
        }
        for (Socket socket : activeSockets) {
            closeQuietly(socket);
        }
        activeSockets.clear();
        workers.shutdownNow();
    }

    private static final class ConnectTarget {
        final String host;
        final int port;

        ConnectTarget(String host, int port) {
            this.host = host;
            this.port = port;
        }
    }
}
