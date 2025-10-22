#!/usr/bin/env node
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {SSEServerTransport} from '@modelcontextprotocol/sdk/server/sse.js';
import {createServer} from 'http';
import express, {Request, Response} from 'express';
import {CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError,} from '@modelcontextprotocol/sdk/types.js';
import axios from 'axios';
import {parseStringPromise} from 'xml2js';

interface MavenMetadata {
    metadata: {
        groupId: string[];
        artifactId: string[];
        versioning: Array<{
            latest?: string[];
            release?: string[];
            versions: Array<{
                version: string[];
            }>;
            lastUpdated?: string[];
        }>;
    };
}

interface MavenCoordinate {
    groupId: string;
    artifactId: string;
    version?: string;
    packaging?: string;
    classifier?: string;
}

const parseMavenCoordinate = (dependency: string): MavenCoordinate => {
    const parts = dependency.split(':');
    if (parts.length < 2) {
        throw new McpError(
            ErrorCode.InvalidParams,
            'Invalid Maven coordinate format. Minimum format is "groupId:artifactId"'
        );
    }

    return {
        groupId: parts[0],
        artifactId: parts[1],
        version: parts[2],
        packaging: parts[3],
        classifier: parts[4]
    };
};

const isPreReleaseVersion = (version: string): boolean => {
    // Maven pre-release qualifiers: alpha, beta, milestone, rc/cr, snapshot
    const preReleasePattern = /-(alpha|a|beta|b|milestone|m|rc|cr|snapshot)/i;
    return preReleasePattern.test(version);
};

const isValidMavenArgs = (
    args: any
): args is { dependency: string } =>
    typeof args === 'object' &&
    args !== null &&
    typeof args.dependency === 'string';


const isValidReleaseArgs = (
    args: any
): args is { dependency: string; excludePreReleases?: boolean } =>
    typeof args === 'object' &&
    args !== null &&
    typeof args.dependency === 'string' &&
    (args.excludePreReleases === undefined || typeof args.excludePreReleases === 'boolean');

const isValidListVersionsArgs = (
    args: any
): args is { dependency: string; depth?: number; excludePreReleases?: boolean } =>
    typeof args === 'object' &&
    args !== null &&
    typeof args.dependency === 'string' &&
    (args.depth === undefined || (typeof args.depth === 'number' && args.depth > 0)) &&
    (args.excludePreReleases === undefined || typeof args.excludePreReleases === 'boolean');

class MavenDepsServer {
    private server: Server;

    constructor() {
        this.server = new Server(
            {
                name: 'maven-deps-server',
                version: '0.1.0',
            },
            {
                capabilities: {
                    tools: {},
                },
            }
        );

        this.setupToolHandlers();

        // Error handling
        this.server.onerror = (error) => console.error('[MCP Error]', error);
        process.on('SIGINT', async () => {
            await this.server.close();
            process.exit(0);
        });
    }

    private setupToolHandlers() {
        this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
            tools: [
                {
                    name: 'get_latest_release',
                    description: 'Get the latest release version of a Maven dependency (excludes pre-releases by default)',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            dependency: {
                                type: 'string',
                                description: 'Maven coordinate in format "groupId:artifactId[:version][:packaging][:classifier]" (e.g. "org.springframework:spring-core" or "org.springframework:spring-core:5.3.20:jar")',
                            },
                            excludePreReleases: {
                                type: 'boolean',
                                description: 'Whether to exclude pre-release versions (alpha, beta, milestone, RC, snapshot). Default: true',
                                default: true,
                            },
                        },
                        required: ['dependency'],
                    },
                },
                {
                    name: 'list_maven_versions',
                    description: 'List Maven dependency versions sorted by last updated date (most recent first)',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            dependency: {
                                type: 'string',
                                description: 'Maven coordinate in format "groupId:artifactId[:packaging][:classifier]" (e.g. "org.springframework:spring-core" or "org.springframework:spring-core:jar")',
                            },
                            depth: {
                                type: 'number',
                                description: 'Number of versions to return (default: 15)',
                                minimum: 1,
                                maximum: 100,
                            },
                            excludePreReleases: {
                                type: 'boolean',
                                description: 'Whether to exclude pre-release versions (alpha, beta, milestone, RC, snapshot). Default: true',
                                default: true,
                            },
                        },
                        required: ['dependency'],
                    },
                },
            ],
        }));

        this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
            switch (request.params.name) {
                case 'get_latest_release':
                    return this.handleGetLatestRelease(request.params.arguments);
                case 'list_maven_versions':
                    return this.handleListVersions(request.params.arguments);
                default:
                    throw new McpError(
                        ErrorCode.MethodNotFound,
                        `Unknown tool: ${request.params.name}`
                    );
            }
        });
    }

    private async fetchLatestFromMetadata(coord: MavenCoordinate, excludePreReleases: boolean): Promise<string | null> {
        try {
            // Construct the maven-metadata.xml URL
            const groupPath = coord.groupId.replace(/\./g, '/');
            const metadataUrl = `https://repo1.maven.org/maven2/${groupPath}/${coord.artifactId}/maven-metadata.xml`;

            const response = await axios.get(metadataUrl, {timeout: 5000});
            const metadata: MavenMetadata = await parseStringPromise(response.data);

            if (!metadata.metadata?.versioning?.[0]) {
                return null;
            }

            const versioning = metadata.metadata.versioning[0];

            // If we need to exclude pre-releases, filter the versions list
            if (excludePreReleases && versioning.versions?.[0]?.version) {
                const allVersions = versioning.versions[0].version;
                const stableVersions = allVersions.filter(v => !isPreReleaseVersion(v));

                if (stableVersions.length > 0) {
                    // Return the last stable version in the list (most recent)
                    return stableVersions[stableVersions.length - 1];
                }
                return null;
            }

            // Return the latest version (which may include pre-releases)
            if (versioning.latest?.[0]) {
                return versioning.latest[0];
            }

            if (versioning.release?.[0]) {
                return versioning.release[0];
            }

            return null;
        } catch (error) {
            // If metadata fetch fails, return null to fall back to Solr API
            return null;
        }
    }

    private async handleGetLatestRelease(args: unknown) {
        if (!isValidReleaseArgs(args)) {
            throw new McpError(
                ErrorCode.InvalidParams,
                'Invalid Maven dependency format'
            );
        }

        const coord = parseMavenCoordinate(args.dependency);
        const excludePreReleases = args.excludePreReleases ?? true; // Default to true

        try {
            // Get the latest version from maven-metadata.xml
            const metadataVersion = await this.fetchLatestFromMetadata(coord, excludePreReleases);

            if (metadataVersion) {
                return {
                    content: [
                        {
                            type: 'text',
                            text: metadataVersion,
                        },
                    ],
                };
            }

            return {
                content: [
                    {
                        type: 'text',
                        text: `No Maven dependency found for ${coord.groupId}:${coord.artifactId}${coord.packaging ? ':' + coord.packaging : ''}`,
                    },
                ],
                isError: true,
            };
        } catch (error) {
            if (axios.isAxiosError(error)) {
                return {
                    content: [
                        {
                            type: 'text',
                            text: `Maven Central API error: ${
                                error.response?.data?.error?.msg ?? error.message
                            }`,
                        },
                    ],
                    isError: true,
                };
            }
            throw error;
        }
    }


    private async handleListVersions(args: unknown) {
        if (!isValidListVersionsArgs(args)) {
            throw new McpError(
                ErrorCode.InvalidParams,
                'Invalid Maven dependency format'
            );
        }

        const coord = parseMavenCoordinate(args.dependency);
        const depth = args.depth || 15;
        const excludePreReleases = args.excludePreReleases ?? true; // Default to true

        try {
            // Get versions from maven-metadata.xml
            const groupPath = coord.groupId.replace(/\./g, '/');
            const metadataUrl = `https://repo1.maven.org/maven2/${groupPath}/${coord.artifactId}/maven-metadata.xml`;

            const response = await axios.get(metadataUrl, {timeout: 5000});
            const metadata: MavenMetadata = await parseStringPromise(response.data);

            if (metadata.metadata?.versioning?.[0]?.versions?.[0]?.version) {
                let allVersions = metadata.metadata.versioning[0].versions[0].version;

                // Filter pre-releases if needed
                if (excludePreReleases) {
                    allVersions = allVersions.filter(v => !isPreReleaseVersion(v));
                }

                if (allVersions.length > 0) {
                    // Reverse to get newest first, then slice to depth
                    const versions = allVersions.reverse().slice(0, depth);
                    return {
                        content: [
                            {
                                type: 'text',
                                text: versions.join('\n'),
                            },
                        ],
                    };
                }
            }

            return {
                content: [
                    {
                        type: 'text',
                        text: `No Maven dependency found for ${coord.groupId}:${coord.artifactId}${coord.packaging ? ':' + coord.packaging : ''}`,
                    },
                ],
                isError: true,
            };
        } catch (error) {
            if (axios.isAxiosError(error)) {
                return {
                    content: [
                        {
                            type: 'text',
                            text: `Maven Central API error: ${
                                error.response?.data?.error?.msg ?? error.message
                            }`,
                        },
                    ],
                    isError: true,
                };
            }
            throw error;
        }
    }

    async run(opts?: { port?: number; host?: string }) {
        let transport: StdioServerTransport | SSEServerTransport | undefined;

        if (opts?.port) {
            const app = express();
            const httpServer = createServer(app);
            let currentTransport: SSEServerTransport | undefined;

            app.get('/sse', (req: Request, res: Response) => {
                currentTransport = new SSEServerTransport('/mcp', res);
                transport = currentTransport;
                this.server.connect(transport).catch(console.error);
                res.on('close', () => {
                    console.error('SSE connection closed');
                    if (currentTransport) {
                        this.server.close();
                        currentTransport = undefined;
                        transport = undefined;
                    }
                });
            });

            app.post('/mcp', express.json(), (req: Request, res: Response) => {
                if (!currentTransport) {
                    res.status(400).send('No active SSE connection');
                    return;
                }
                res.json({message: 'Message received'});
            });

            const host = opts.host || 'localhost';
            await new Promise<void>((resolve) => {
                httpServer.listen(opts.port, host, () => {
                    console.error(`Maven Dependencies MCP server running on SSE at http://${host}:${opts.port}`);
                    resolve();
                });
            });
        } else {
            transport = new StdioServerTransport();
            await this.server.connect(transport);
            console.error('Maven Dependencies MCP server running on stdio');
        }
    }
}

const server = new MavenDepsServer();

// Check if port is provided as command line argument
const portArg = process.argv.find(arg => arg.startsWith('--port='));
const port = portArg ? parseInt(portArg.split('=')[1]) : undefined;
const hostArg = process.argv.find(arg => arg.startsWith('--host='));
const host = hostArg ? hostArg.split('=')[1] : undefined;

server.run({port, host}).catch(console.error);
