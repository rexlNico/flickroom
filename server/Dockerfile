FROM rust:1-slim-trixie AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src src
RUN cargo build --release --locked -j 2

FROM debian:trixie-slim
COPY --from=build /src/target/release/flickroom-server /usr/local/bin/flickroom-server
USER nobody
EXPOSE 8787
CMD ["flickroom-server"]
