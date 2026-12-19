import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { MessageErrorCode } from '../../src/common/errors/error-codes';
import {
  DEPENDENCY_PROBES_TOKEN,
  DependencyProbe,
} from '../../src/health/domain/dependency-probe.port';

describe('Health & Error Envelope Integration (M-API-12)', () => {
  let app: INestApplication;
  let probes: DependencyProbe[];

  async function createApp(customProbes: DependencyProbe[]): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DEPENDENCY_PROBES_TOKEN)
      .useValue(customProbes)
      .compile();

    const nestApp = moduleRef.createNestApplication();
    await nestApp.init();
    return nestApp;
  }

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('GET /health/live returns 200 process-only with {data, meta} and trace headers', async () => {
    probes = [];
    app = await createApp(probes);

    const res = await request(app.getHttpServer())
      .get('/health/live')
      .set('X-Request-ID', 'req-live-01')
      .set('traceparent', '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01')
      .expect(200);

    expect(res.headers['x-request-id']).toBe('req-live-01');
    expect(res.headers['traceparent']).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-/);
    expect(res.body).toEqual({
      data: {
        status: 'ok',
        uptime_sec: expect.any(Number),
      },
      meta: {
        request_id: 'req-live-01',
      },
    });
  });

  it('GET /health/ready returns 200 when MongoDB, Kafka, and S3 probes are healthy', async () => {
    probes = [
      { name: 'mongodb', check: async () => ({ name: 'mongodb', healthy: true }) },
      { name: 'kafka', check: async () => ({ name: 'kafka', healthy: true }) },
      { name: 's3', check: async () => ({ name: 's3', healthy: true }) },
    ];
    app = await createApp(probes);

    const res = await request(app.getHttpServer()).get('/health/ready').expect(200);
    expect(res.body.data).toEqual({
      status: 'ok',
      checks: {
        mongodb: { status: 'up' },
        kafka: { status: 'up' },
        s3: { status: 'up' },
      },
    });
    expect(res.body.meta.request_id).toBeTruthy();
  });

  it('GET /health/ready returns 503 MESSAGE_DEPENDENCY_UNAVAILABLE when a probe fails or throws', async () => {
    probes = [
      { name: 'mongodb', check: async () => ({ name: 'mongodb', healthy: true }) },
      { name: 'kafka', check: async () => ({ name: 'kafka', healthy: false, reason: 'KAFKA_BROKERS missing' }) },
      { name: 's3', check: async () => { throw new Error('S3 timeout'); } },
    ];
    app = await createApp(probes);

    const res = await request(app.getHttpServer())
      .get('/health/ready')
      .set('traceparent', '00-11111111111111111111111111111111-2222222222222222-01')
      .expect(503);

    expect(res.body).toEqual({
      error: {
        code: MessageErrorCode.MESSAGE_DEPENDENCY_UNAVAILABLE,
        message: 'Required dependency is unavailable',
        details: {
          checks: {
            mongodb: { status: 'up' },
            kafka: { status: 'down', reason: 'KAFKA_BROKERS missing' },
            s3: { status: 'down', reason: 'S3 timeout' },
          },
        },
        trace_id: '11111111111111111111111111111111',
      },
    });
  });

  it('returns standard error envelope for unknown routes (404)', async () => {
    app = await createApp([]);
    const res = await request(app.getHttpServer()).get('/api/v1/unknown').expect(404);
    expect(res.body.error.code).toBe(MessageErrorCode.MESSAGE_NOT_FOUND);
    expect(res.body.error.trace_id).toMatch(/^[0-9a-f]{32}$/);
  });
});
