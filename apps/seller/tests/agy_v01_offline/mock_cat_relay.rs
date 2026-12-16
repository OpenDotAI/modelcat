use futures_util::{SinkExt, StreamExt};
use std::{
    net::SocketAddr,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
};

#[derive(Clone)]
pub(crate) struct MockCatRelayState {
    pub(crate) valid_tokens: Arc<Vec<String>>,
    pub(crate) target_map: Arc<std::collections::HashMap<String, SocketAddr>>,
    pub(crate) unavailable_regions: Arc<Vec<String>>,
    pub(crate) queries: Arc<Mutex<Vec<(String, Option<String>, Option<String>, String)>>>,
    pub(crate) tunnel_hits: Arc<AtomicUsize>,
}

pub(crate) struct MockCatGateway {
    pub(crate) addr: SocketAddr,
    handle: tokio::task::JoinHandle<()>,
}

impl MockCatGateway {
    pub(crate) async fn start(state: MockCatRelayState) -> Self {
        use tokio_tungstenite::tungstenite::handshake::server::{
            ErrorResponse, Request as WsRequest, Response as WsResponse,
        };

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock CAT gateway");
        let addr = listener.local_addr().expect("mock CAT gateway addr");
        let handle = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let conn_state = state.clone();
                tokio::spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    let mut stream = stream;
                    let mut peek_buf = [0u8; 256];
                    if let Ok(n) = stream.peek(&mut peek_buf).await {
                        let preview = String::from_utf8_lossy(&peek_buf[..n]);
                        if preview.starts_with("GET /market/api/egress/profile") {
                            let mut discard = [0u8; 2048];
                            let _ = stream.read(&mut discard).await;
                            let _ = stream
                                .write_all(
                                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                                )
                                .await;
                            let _ = stream.shutdown().await;
                            return;
                        }
                    }

                    let chosen_target: Arc<Mutex<Option<SocketAddr>>> = Arc::new(Mutex::new(None));
                    let chosen_cb = Arc::clone(&chosen_target);
                    let cb = move |req: &WsRequest,
                                   resp: WsResponse|
                          -> Result<WsResponse, ErrorResponse> {
                        let make_err = |code: u16, body: &str| -> ErrorResponse {
                            tokio_tungstenite::tungstenite::http::Response::builder()
                                .status(code)
                                .body(Some(body.to_owned()))
                                .unwrap()
                        };
                        let auth = req
                            .headers()
                            .get("authorization")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        let token = auth.strip_prefix("Bearer ").unwrap_or("");
                        if !conn_state.valid_tokens.iter().any(|t| t == token) {
                            return Err(make_err(401, "unauthorized"));
                        }
                        let uri = req.uri();
                        if uri.path() != "/market/relay/tunnel" {
                            return Err(make_err(404, "not found"));
                        }
                        let parsed = reqwest::Url::parse(&format!(
                            "http://127.0.0.1{}",
                            uri.path_and_query().map(|pq| pq.as_str()).unwrap_or("/")
                        ))
                        .unwrap();
                        let mut target = String::new();
                        let mut account = None;
                        let mut region = None;
                        for (k, v) in parsed.query_pairs() {
                            match k.as_ref() {
                                "target" => target = v.into_owned(),
                                "account" => account = Some(v.into_owned()),
                                "region" => region = Some(v.into_owned()),
                                _ => {}
                            }
                        }
                        conn_state.queries.lock().unwrap().push((
                            target.clone(),
                            account,
                            region.clone(),
                            token.to_owned(),
                        ));

                        if let Some(ref reg) = region {
                            if conn_state.unavailable_regions.iter().any(|r| r == reg) {
                                return Err(make_err(503, "region_unavailable"));
                            }
                        }
                        let Some(&mapped) = conn_state.target_map.get(&target) else {
                            return Err(make_err(403, "target not allowlisted"));
                        };
                        *chosen_cb.lock().unwrap() = Some(mapped);
                        conn_state.tunnel_hits.fetch_add(1, Ordering::SeqCst);
                        Ok(resp)
                    };

                    let Ok(ws) = tokio_tungstenite::accept_hdr_async(stream, cb).await else {
                        return;
                    };
                    let mapped = *chosen_target.lock().unwrap();
                    if let Some(mapped) = mapped {
                        pump_mock_cat_ws_to_tcp(ws, mapped).await;
                    }
                });
            }
        });
        Self { addr, handle }
    }
}

impl Drop for MockCatGateway {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

async fn pump_mock_cat_ws_to_tcp(
    ws: tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    target: SocketAddr,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_tungstenite::tungstenite::Message as WsMsg;

    let (mut ws_sink, mut ws_stream) = ws.split();
    let Ok(mut tcp) = tokio::net::TcpStream::connect(target).await else {
        let _ = ws_sink.send(WsMsg::Close(None)).await;
        return;
    };
    let (mut tcp_read, mut tcp_write) = tcp.split();
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        tokio::select! {
            read_res = tcp_read.read(&mut buf) => {
                match read_res {
                    Ok(0) | Err(_) => {
                        let _ = ws_sink.send(WsMsg::Close(None)).await;
                        break;
                    }
                    Ok(n) => {
                        if ws_sink.send(WsMsg::Binary(buf[..n].to_vec())).await.is_err() {
                            break;
                        }
                    }
                }
            }
            ws_msg = ws_stream.next() => {
                match ws_msg {
                    Some(Ok(WsMsg::Binary(data))) => {
                        if tcp_write.write_all(&data).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(WsMsg::Close(_))) | None | Some(Err(_)) => {
                        let _ = tcp_write.shutdown().await;
                        break;
                    }
                    Some(Ok(_)) => {}
                }
            }
        }
    }
}
