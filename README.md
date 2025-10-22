# Maven Versions MCP Server

An MCP (Model Context Protocol) server for querying Maven dependency versions from Maven Central.

> **Note:** This project is forked from [Bigsy/maven-mcp-server](https://github.com/Bigsy/maven-mcp-server)

## Overview

This server provides tools to query Maven Central for dependency information using maven-metadata.xml files. It fetches version information directly from Maven Central's repository metadata.

## Features

- **Get Latest Release**: Retrieve the latest release version of a Maven dependency
- **List Versions**: List available versions of a Maven dependency
- **Pre-release Filtering**: Optionally exclude pre-release versions (alpha, beta, milestone, RC, snapshot)

## Installation

```bash
npm install
```

## Usage

### Stdio Mode (Default)

```bash
npm start
```

### SSE Mode (HTTP Server)

```bash
npm start -- --port=3000 --host=localhost
```

## Available Tools

### get_latest_release

Get the latest release version of a Maven dependency.

**Parameters:**
- `dependency` (required): Maven coordinate in format `groupId:artifactId[:version][:packaging][:classifier]`
- `excludePreReleases` (optional, default: true): Whether to exclude pre-release versions

**Example:**
```
groupId:artifactId
org.springframework:spring-core
```

### list_maven_versions

List Maven dependency versions sorted by release date (most recent first).

**Parameters:**
- `dependency` (required): Maven coordinate in format `groupId:artifactId[:packaging][:classifier]`
- `depth` (optional, default: 15): Number of versions to return (max: 100)
- `excludePreReleases` (optional, default: true): Whether to exclude pre-release versions

**Example:**
```
groupId:artifactId
org.springframework:spring-core
```

## How It Works

The server fetches version information directly from Maven Central's maven-metadata.xml files located at:
```
https://repo1.maven.org/maven2/{groupId}/{artifactId}/maven-metadata.xml
```

This approach provides fast and reliable access to Maven dependency version information without relying on search APIs.

## Pre-release Detection

The server automatically detects and can filter pre-release versions based on common Maven qualifiers:
- alpha (a)
- beta (b)
- milestone (m)
- rc/cr (release candidate)
- snapshot

## License

MIT
