# Private synthetic reference node

Use Docker Compose v2 with Linux containers. Build from the repository root. The build needs the pinned Node image and locked npm packages. The running service has no published port, external network interface, model download or cloud credentials. Use only the bundled fixtures. Keep them readable by container UID 1000 and immutable on the host while the node runs.

```sh
docker compose -p opengxp-tap -f deploy/compose.yaml config --quiet
docker compose -p opengxp-tap -f deploy/compose.yaml build node
docker compose -p opengxp-tap -f deploy/compose.yaml up -d --wait node
docker compose -p opengxp-tap -f deploy/compose.yaml exec -T node node apps/node-proxy/qualify.ts
```

The last command checks the running node and exits nonzero on any failed assertion. Retain the single JSON result alongside the image ID and source revision. It lists the checks executed and two serial and four concurrent replies. The container checks inspect the read-only root and store, effective capabilities, UID, privilege restrictions and loopback interfaces. They do not attempt outbound connections.

The image records the Node binary digest at build time. The [fixture profile](../apps/node-proxy/profile.ts) pins all four files separately from the mounted store. On startup the node rehashes the files and runtime before listening on `127.0.0.1:8080`. A changed file produces a startup refusal code. Review the store and image, then recreate the service from trusted inputs. Keep the original refusal for diagnosis.

The identity endpoint is `GET /v1/tap/identity`. The rehearsal uses a per-start access key held in a private memory-backed directory. It submits only synthetic probes to `POST /v1/chat/completions`. The fixture counts one token per UTF-8 byte and returns one fixed reply. The probes cover synchronous and buffered streaming replies, including the usage event and final `[DONE]` marker. A failed request logs its code and item ID. The access key never needs to leave the container.

The approval list is an unsigned fixture. This rehearsal does not demonstrate gateway ticket authorization, a real tokenizer or model, model repeatability, hardware identity, a full IQ/OQ protocol or signed evidence. Never expose this service as an inference gateway.

The [local engine supervisor](../docs/controls.md) is a separate command. This fixture image contains no engine and cannot be switched into an inference service.

To remove this isolated project, run the following from the same checkout.

```sh
docker compose -p opengxp-tap -f deploy/compose.yaml down
```
