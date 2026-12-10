"""Tests for the status_checker module."""
import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from custom_components.homelable import status_checker


@pytest.fixture(autouse=True)
def _allow_all_hosts():
    """Bypass the SSRF host filter so unit tests can use synthetic hostnames.

    The filter resolves DNS, which is blocked under pytest-socket. Tests that
    care about the filter live in `test_status_checker_security`.
    """
    with patch.object(status_checker, "_host_is_allowed", return_value=True):
        yield


@pytest.mark.asyncio
async def test_check_none_returns_online() -> None:
    """check_method='none' always reports online without probing."""
    result = await status_checker.check_node("none", None, None)
    assert result == {"status": "online", "response_time_ms": None}


@pytest.mark.asyncio
async def test_check_no_host_returns_unknown() -> None:
    """No target and no IP → status unknown."""
    result = await status_checker.check_node("ping", None, None)
    assert result == {"status": "unknown", "response_time_ms": None}


@pytest.mark.asyncio
async def test_check_ping_online() -> None:
    """Successful ping → online with response_time_ms set."""
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(True, None))):
        result = await status_checker.check_node("ping", None, "10.0.0.1")
    assert result["status"] == "online"
    assert isinstance(result["response_time_ms"], int)


@pytest.mark.asyncio
async def test_check_ping_offline() -> None:
    """Failed ping → offline."""
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(False, None))):
        result = await status_checker.check_node("ping", None, "10.0.0.1")
    assert result["status"] == "offline"


@pytest.mark.asyncio
async def test_check_uses_target_over_ip() -> None:
    """target wins over ip when both provided."""
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(True, None))) as mock:
        await status_checker.check_node("ping", "host.local", "10.0.0.1")
    mock.assert_awaited_once_with("host.local")


@pytest.mark.asyncio
async def test_check_ip_first_value_when_comma_separated() -> None:
    """Multi-IP field uses only the first address."""
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(True, None))) as mock:
        await status_checker.check_node("ping", None, "10.0.0.1, 10.0.0.2")
    mock.assert_awaited_once_with("10.0.0.1")


@pytest.mark.asyncio
async def test_check_ping_strips_url_target() -> None:
    """A URL typed into a ping target is reduced to its host before pinging.

    Regression for #24: the `http://...` placeholder leads users to enter a
    URL even for ping checks; the scheme used to break resolution and the
    device was wrongly reported offline.
    """
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(True, None))) as mock:
        await status_checker.check_node("ping", "http://192.168.1.10:8080", None)
    mock.assert_awaited_once_with("192.168.1.10")


@pytest.mark.asyncio
async def test_check_ping_strips_host_port_target() -> None:
    """A `host:port` ping target is reduced to the bare host."""
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(True, None))) as mock:
        await status_checker.check_node("ping", "host.local:8080", None)
    mock.assert_awaited_once_with("host.local")


@pytest.mark.asyncio
async def test_check_ssh_strips_url_target() -> None:
    """SSH target with a scheme is reduced to the host before connecting."""
    with patch.object(status_checker, "_tcp_connect", AsyncMock(return_value=True)) as mock:
        await status_checker.check_node("ssh", "ssh://10.0.0.1", None)
    mock.assert_awaited_once_with("10.0.0.1", 22)


@pytest.mark.asyncio
async def test_check_tcp_parses_url_port() -> None:
    """tcp check pulls the port from a full URL target."""
    with patch.object(status_checker, "_tcp_connect", AsyncMock(return_value=True)) as mock:
        await status_checker.check_node("tcp", "http://host:8080/path", None)
    mock.assert_awaited_once_with("host", 8080)


@pytest.mark.asyncio
async def test_check_http_prepends_scheme() -> None:
    """http check adds http:// when target lacks scheme."""
    with patch.object(status_checker, "_http_get", AsyncMock(return_value=True)) as mock:
        await status_checker.check_node("http", "example.com", None)
    mock.assert_awaited_once_with("http://example.com", verify=False)


@pytest.mark.asyncio
async def test_check_tcp_parses_port() -> None:
    """tcp check parses host:port."""
    with patch.object(status_checker, "_tcp_connect", AsyncMock(return_value=True)) as mock:
        await status_checker.check_node("tcp", "host:8080", None)
    mock.assert_awaited_once_with("host", 8080)


@pytest.mark.asyncio
async def test_check_ssh_uses_port_22() -> None:
    with patch.object(status_checker, "_tcp_connect", AsyncMock(return_value=True)) as mock:
        await status_checker.check_node("ssh", None, "10.0.0.1")
    mock.assert_awaited_once_with("10.0.0.1", 22)


@pytest.mark.asyncio
async def test_check_unknown_method_falls_back_to_ping() -> None:
    """Unknown check_method silently uses ping."""
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(True, None))) as mock:
        await status_checker.check_node("bogus", None, "10.0.0.1")
    mock.assert_awaited_once()


@pytest.mark.asyncio
async def test_check_exception_returns_offline() -> None:
    """Any unexpected exception during probing → offline."""
    with patch.object(
        status_checker, "_ping", AsyncMock(side_effect=RuntimeError("boom"))
    ):
        result = await status_checker.check_node("ping", None, "10.0.0.1")
    assert result == {"status": "offline", "response_time_ms": None}


# --- IPv6 detection (#196 B2) ---

def test_is_ipv6_detects_literals() -> None:
    assert status_checker._is_ipv6("fe80::1")
    assert status_checker._is_ipv6("[2001:db8::1]")
    assert not status_checker._is_ipv6("192.168.1.1")
    assert not status_checker._is_ipv6("example.com")


# --- Per-service status checks (#196 follow-up) ---

@pytest.mark.asyncio
async def test_check_service_web_online() -> None:
    """A web port that answers HTTP → online."""
    svc = {"port": 8080, "protocol": "tcp", "service_name": "http"}
    with patch.object(
        status_checker, "_http_get", AsyncMock(return_value=True)
    ) as mock:
        status = await status_checker.check_service(svc, "10.0.0.5")
    assert status == "online"
    assert mock.call_args.args[0] == "http://10.0.0.5:8080"


@pytest.mark.asyncio
async def test_check_service_web_offline() -> None:
    svc = {"port": 8080, "protocol": "tcp", "service_name": "http"}
    with patch.object(status_checker, "_http_get", AsyncMock(return_value=False)):
        status = await status_checker.check_service(svc, "10.0.0.5")
    assert status == "offline"


@pytest.mark.asyncio
async def test_check_service_https_port_uses_https_scheme() -> None:
    svc = {"port": 443, "protocol": "tcp", "service_name": "web"}
    with patch.object(
        status_checker, "_http_get", AsyncMock(return_value=True)
    ) as mock:
        await status_checker.check_service(svc, "10.0.0.5")
    assert mock.call_args.args[0] == "https://10.0.0.5:443"


@pytest.mark.asyncio
async def test_check_service_non_http_port_is_unknown() -> None:
    """SSH and other non-web ports are never probed — stay grey."""
    svc = {"port": 22, "protocol": "tcp", "service_name": "ssh"}
    with patch.object(status_checker, "_http_get", AsyncMock()) as mock:
        status = await status_checker.check_service(svc, "10.0.0.5")
    assert status == "unknown"
    mock.assert_not_called()


@pytest.mark.asyncio
async def test_check_service_udp_is_unknown() -> None:
    svc = {"port": 53, "protocol": "udp", "service_name": "dns"}
    status = await status_checker.check_service(svc, "10.0.0.5")
    assert status == "unknown"


@pytest.mark.asyncio
async def test_check_service_portless_non_web_is_unknown() -> None:
    svc = {"protocol": "tcp", "service_name": "smtp"}
    status = await status_checker.check_service(svc, "10.0.0.5")
    assert status == "unknown"


@pytest.mark.asyncio
async def test_check_service_no_host_is_unknown() -> None:
    svc = {"port": 80, "protocol": "tcp", "service_name": "http"}
    assert await status_checker.check_service(svc, None) == "unknown"


@pytest.mark.asyncio
async def test_check_services_returns_one_row_per_service() -> None:
    services = [
        {"port": 80, "protocol": "tcp", "service_name": "http"},
        {"port": 22, "protocol": "tcp", "service_name": "ssh"},
    ]
    with patch.object(status_checker, "_http_get", AsyncMock(return_value=True)):
        rows = await status_checker.check_services("10.0.0.5", services)
    assert rows == [
        {"port": 80, "protocol": "tcp", "host": None, "status": "online"},
        {"port": 22, "protocol": "tcp", "host": None, "status": "unknown"},
    ]


# --- Per-service host override ---

async def _captured_url(svc: dict, host: str | None) -> str | None:
    """Run check_service with the network stubbed out; return the probed URL."""
    captured: dict[str, str] = {}

    async def fake_http_get(url: str, verify: bool = False) -> bool:
        captured["url"] = url
        return True

    with (
        patch.object(status_checker, "_http_get", fake_http_get),
        patch.object(status_checker, "_host_is_allowed", lambda *_: True),
    ):
        await status_checker.check_service(svc, host)
    return captured.get("url")


@pytest.mark.asyncio
async def test_check_service_uses_the_host_override() -> None:
    svc = {"port": 8080, "protocol": "tcp", "service_name": "blog", "host": "blog.example.com"}
    assert await _captured_url(svc, "10.0.0.1") == "http://blog.example.com"


@pytest.mark.asyncio
async def test_check_service_drops_the_scanned_port_behind_a_reverse_proxy() -> None:
    """An override points at a proxy; the internal scanned port would break it."""
    svc = {
        "port": 8083,
        "protocol": "tcp",
        "service_name": "blog",
        "host": "https://mywebserver.mydomain.com",
    }
    assert await _captured_url(svc, "192.168.100.100") == "https://mywebserver.mydomain.com"


@pytest.mark.asyncio
async def test_check_service_falls_back_to_the_node_host_when_override_is_blank() -> None:
    svc = {"port": 8080, "protocol": "tcp", "service_name": "blog", "host": "   "}
    assert await _captured_url(svc, "10.0.0.1") == "http://10.0.0.1:8080"


@pytest.mark.asyncio
async def test_check_service_honours_a_scheme_in_the_override() -> None:
    svc = {"protocol": "tcp", "service_name": "blog", "host": "https://blog.example.com"}
    assert await _captured_url(svc, "10.0.0.1") == "https://blog.example.com"


@pytest.mark.asyncio
async def test_check_service_takes_the_port_from_the_override() -> None:
    svc = {"protocol": "tcp", "service_name": "blog", "host": "blog.example.com:8443"}
    assert await _captured_url(svc, "10.0.0.1") == "https://blog.example.com:8443"


@pytest.mark.asyncio
async def test_check_service_keeps_the_port_typed_into_the_override() -> None:
    svc = {"port": 3000, "protocol": "tcp", "service_name": "blog", "host": "blog.example.com:8443"}
    assert await _captured_url(svc, "10.0.0.1") == "http://blog.example.com:8443"


@pytest.mark.asyncio
async def test_check_service_uses_the_first_host_of_a_comma_list_override() -> None:
    svc = {
        "port": 8080,
        "protocol": "tcp",
        "service_name": "blog",
        "host": "blog.example.com, alt.example.com",
    }
    assert await _captured_url(svc, "10.0.0.1") == "http://blog.example.com"


@pytest.mark.asyncio
async def test_check_service_brackets_an_ipv6_override() -> None:
    svc = {"port": 80, "protocol": "tcp", "service_name": "http", "host": "[2001:db8::1]:8080"}
    assert await _captured_url(svc, "10.0.0.1") == "http://[2001:db8::1]:8080"


@pytest.mark.asyncio
async def test_check_service_skips_a_non_http_port_behind_an_override() -> None:
    svc = {"port": 5432, "protocol": "tcp", "service_name": "postgres", "host": "db.example.com"}
    with patch.object(status_checker, "_http_get", AsyncMock()) as mock:
        assert await status_checker.check_service(svc, "10.0.0.1") == "unknown"
    mock.assert_not_called()


@pytest.mark.asyncio
async def test_check_services_echoes_the_host_override() -> None:
    services = [
        {"port": 443, "protocol": "tcp", "service_name": "blog", "host": "blog.example.com"}
    ]
    with (
        patch.object(status_checker, "_http_get", AsyncMock(return_value=True)),
        patch.object(status_checker, "_host_is_allowed", lambda *_: True),
    ):
        rows = await status_checker.check_services("10.0.0.1", services)
    assert rows == [
        {"port": 443, "protocol": "tcp", "host": "blog.example.com", "status": "online"},
    ]


# --- HTTPS verify: SSL context built off the event loop (blocking-call fix) ---

@pytest.fixture(autouse=True)
def _reset_ssl_context():
    """Clear the cached SSL context so each test observes a fresh build."""
    status_checker._ssl_context = None
    yield
    status_checker._ssl_context = None


@pytest.mark.asyncio
async def test_verifying_ssl_context_built_in_thread_and_cached() -> None:
    """The verifying context is created via a thread (never load CA on the loop)
    and reused on subsequent calls."""
    import ssl

    with patch.object(
        status_checker.asyncio, "to_thread", wraps=status_checker.asyncio.to_thread
    ) as to_thread:
        ctx1 = await status_checker._verifying_ssl_context()
        ctx2 = await status_checker._verifying_ssl_context()

    assert isinstance(ctx1, ssl.SSLContext)
    assert ctx1 is ctx2  # cached, not rebuilt
    to_thread.assert_awaited_once()  # only the first call builds it


class _FakeStream:
    """Async context manager standing in for httpx.AsyncClient.stream()."""

    def __init__(self, status_code: int) -> None:
        self.status_code = status_code

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


@pytest.mark.asyncio
async def test_http_get_verify_passes_ssl_context_not_true() -> None:
    """_http_get(verify=True) must hand httpx a pre-built SSLContext, so httpx
    never loads the CA bundle (blocking I/O) on the event loop."""
    import ssl

    captured: dict = {}

    class _FakeClient:
        def __init__(self, **kwargs):
            captured.update(kwargs)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        def stream(self, method, url):
            return _FakeStream(200)

    with patch.object(status_checker.httpx, "AsyncClient", _FakeClient):
        assert await status_checker._http_get("https://example.com", verify=True)

    assert isinstance(captured["verify"], ssl.SSLContext)
    assert captured["verify"] is not True


@pytest.mark.asyncio
async def test_http_get_no_verify_stays_false() -> None:
    """verify=False keeps verify False — no SSL context, no CA load at all."""
    captured: dict = {}

    class _FakeClient:
        def __init__(self, **kwargs):
            captured.update(kwargs)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        def stream(self, method, url):
            return _FakeStream(204)

    with patch.object(status_checker.httpx, "AsyncClient", _FakeClient):
        assert await status_checker._http_get("http://example.com", verify=False)

    assert captured["verify"] is False


# --- Regression: an endless response body must not be buffered (standalone #375) ---

_CHUNK = b"\0" * 65536


def _endless_body(counter: dict):
    """
    A body that never ends and declares no Content-Length (a Freebox
    bandwidth-test port, an MJPEG camera). Bounded at 512 chunks (32 MiB) so a
    regression fails the test instead of hanging the suite forever.
    """

    async def gen():
        for _ in range(512):
            counter["chunks"] += 1
            yield _CHUNK

    return gen()


@pytest.mark.asyncio
async def test_http_get_does_not_read_the_body() -> None:
    # _http_get only needs the status line. Buffering the body of an endless
    # stream grows memory without bound, so assert not one chunk is pulled.
    counter = {"chunks": 0}
    real_client = httpx.AsyncClient

    def factory(**kwargs):
        kwargs.pop("verify", None)
        return real_client(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(
                    200,
                    headers={"Content-Type": "application/octet-stream"},
                    content=_endless_body(counter),
                )
            ),
            **kwargs,
        )

    with patch.object(status_checker.httpx, "AsyncClient", factory):
        assert await status_checker._http_get("http://192.168.1.254:8095/") is True
    assert counter["chunks"] == 0


@pytest.mark.asyncio
async def test_check_services_empty() -> None:
    assert await status_checker.check_services("10.0.0.5", []) == []


@pytest.mark.asyncio
async def test_check_service_raw_print_port_is_unknown() -> None:
    """A 9100 service stays grey — an HTTP check would print a page (#87)."""
    for port in (515, 631, 9100, 9101, 9102):
        svc = {"port": port, "protocol": "tcp", "service_name": "printer"}
        with patch.object(status_checker, "_http_get", AsyncMock()) as mock:
            status = await status_checker.check_service(svc, "10.0.0.5")
        assert status == "unknown"
        mock.assert_not_called()


# --- _ping RTT parsing (port of homelable #477) ---

LINUX_PING_OUTPUT = """PING 192.168.1.1 (192.168.1.1) 56(84) bytes of data.
64 bytes from 192.168.1.1: icmp_seq=1 ttl=64 time=0.812 ms
64 bytes from 192.168.1.1: icmp_seq=2 ttl=64 time=0.344 ms

--- 192.168.1.1 ping statistics ---
2 packets transmitted, 2 received, 0% packet loss, time 1001ms
rtt min/avg/max/mdev = 0.344/0.578/0.812/0.234 ms
"""


def _fake_proc(returncode: int, stdout: bytes):
    async def fake_exec(*args, **kwargs):
        fake_exec.kwargs = kwargs
        proc = MagicMock()
        proc.returncode = returncode
        proc.communicate = AsyncMock(return_value=(stdout, b""))
        # wait() on a filled pipe deadlocks, so it must not be what _ping calls.
        proc.wait = AsyncMock(side_effect=AssertionError("must use communicate()"))
        return proc

    return fake_exec


def test_parse_rtt_reads_probe_lines_not_the_summary() -> None:
    # min of the two probes (0.344) rounded; not "time 1001ms", not the rtt line.
    assert status_checker._parse_rtt_ms(LINUX_PING_OUTPUT) == 0


def test_parse_rtt_takes_the_minimum_probe() -> None:
    output = (
        "64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=42.5 ms\n"
        "64 bytes from 10.0.0.1: icmp_seq=2 ttl=64 time=12.4 ms\n"
    )
    assert status_checker._parse_rtt_ms(output) == 12


def test_parse_rtt_windows_and_localized_wording() -> None:
    assert status_checker._parse_rtt_ms("Reply from 10.0.0.1: bytes=32 time<1ms TTL=64") == 1
    assert status_checker._parse_rtt_ms("Reponse de 10.0.0.1 : octets=32 temps=3ms TTL=64") == 3
    assert status_checker._parse_rtt_ms("Antwort von 10.0.0.1: Bytes=32 Zeit=5ms TTL=64") == 5


def test_parse_rtt_comma_decimal_and_unparseable() -> None:
    assert status_checker._parse_rtt_ms("icmp_seq=1 ttl=64 time=12,7 ms") == 13
    assert status_checker._parse_rtt_ms("") is None
    assert status_checker._parse_rtt_ms("ping: unknown host nope.local") is None


async def test_ping_returns_parsed_rtt_and_pipes_stdout() -> None:
    fake = _fake_proc(0, LINUX_PING_OUTPUT.encode())
    with patch("asyncio.create_subprocess_exec", side_effect=fake):
        ok, rtt_ms = await status_checker._ping("192.168.1.1")
    assert (ok, rtt_ms) == (True, 0)
    assert fake.kwargs["stdout"] is asyncio.subprocess.PIPE


async def test_ping_offline_reports_no_rtt() -> None:
    with patch("asyncio.create_subprocess_exec", side_effect=_fake_proc(1, b"")):
        assert await status_checker._ping("192.168.1.99") == (False, None)


async def test_ping_undecodable_output_keeps_online_without_rtt() -> None:
    with patch("asyncio.create_subprocess_exec", side_effect=_fake_proc(0, b"\xff\xfe x")):
        assert await status_checker._ping("192.168.1.1") == (True, None)


async def test_check_node_reports_ping_rtt_not_walltime() -> None:
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(True, 3))):
        result = await status_checker.check_node("ping", None, "10.0.0.1")
    assert result == {"status": "online", "response_time_ms": 3}


async def test_check_node_keeps_a_zero_rtt() -> None:
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(True, 0))):
        result = await status_checker.check_node("ping", None, "10.0.0.1")
    assert result["response_time_ms"] == 0


async def test_check_node_falls_back_to_walltime_when_rtt_unparseable() -> None:
    with patch.object(status_checker, "_ping", AsyncMock(return_value=(True, None))):
        result = await status_checker.check_node("ping", None, "10.0.0.1")
    assert isinstance(result["response_time_ms"], int)
