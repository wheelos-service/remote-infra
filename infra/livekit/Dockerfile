FROM golang:1.27.4-alpine3.24@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS builder
ARG GOPROXY
ENV GOTOOLCHAIN=local CGO_ENABLED=0 PATH="/go/bin:${PATH}"
RUN apk add --no-cache bash git
WORKDIR /src
RUN git clone --branch master --no-checkout --depth 1 https://github.com/livekit/livekit && \
    cd livekit && git fetch --depth 1 origin 4b9f2f75ed3bd0cb66fd38a3446a0a1ddc81fc2c && \
    git checkout --detach 4b9f2f75ed3bd0cb66fd38a3446a0a1ddc81fc2c
WORKDIR /src/livekit
COPY teleoptrace pkg/teleoptrace
COPY trace.patch /tmp/trace.patch
RUN git apply /tmp/trace.patch
# Use the Mage version and checksums from the pinned LiveKit module. Its
# bootstrap script otherwise clones the current Mage default branch.
RUN go install github.com/magefile/mage
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download && go test ./pkg/teleoptrace && mage && \
    go test ./pkg/sfu/packettrailer ./pkg/sfu -run 'Test(StripTrailer|DownTrackReplaysPacketTrailerStripOnRetransmit)'

FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
RUN apk upgrade --no-cache
LABEL org.opencontainers.image.source="https://github.com/livekit/livekit" \
      org.opencontainers.image.revision="4b9f2f75ed3bd0cb66fd38a3446a0a1ddc81fc2c"
COPY --from=builder /src/livekit/bin/livekit-server /livekit-server
ENTRYPOINT ["/livekit-server"]
