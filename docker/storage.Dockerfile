# syntax=docker/dockerfile:1.7
# Single-node bundle, ADR205. Existing MinIO data is never mounted here.
FROM chrislusf/seaweedfs:4.51@sha256:f7a49e3f3972ebed5be2ed4befa4a0c68eb7bdddba6e692d42729ceb545134b8
COPY --chmod=755 docker/storage-entrypoint.sh /usr/local/bin/vewport-storage
COPY --chmod=755 docker/storage-health.sh /usr/local/bin/vewport-storage-health
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=5 \
    CMD /usr/local/bin/vewport-storage-health
ENTRYPOINT ["/usr/local/bin/vewport-storage"]
CMD []
