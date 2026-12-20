import { verifyMagicBytes } from '../../src/attachments/domain/attachment-policy';
import { MetricsService } from '../../src/observability/application/metrics.service';

describe('Phase 5 Unit — Magic Bytes Verification & Prometheus Metrics', () => {
  describe('verifyMagicBytes', () => {
    it('accepts valid PNG, JPEG, GIF, WEBP, PDF, and plain text headers', () => {
      expect(
        verifyMagicBytes('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      ).toEqual({ ok: true });
      expect(verifyMagicBytes('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toEqual({
        ok: true,
      });
      expect(verifyMagicBytes('image/gif', Buffer.from('GIF89a...'))).toEqual({ ok: true });
      expect(verifyMagicBytes('image/webp', Buffer.from('RIFFxxxxWEBP'))).toEqual({ ok: true });
      expect(verifyMagicBytes('application/pdf', Buffer.from('%PDF-1.7'))).toEqual({ ok: true });
      expect(verifyMagicBytes('text/plain', Buffer.from('Hello Taca'))).toEqual({ ok: true });
    });

    it('blocks Windows PE (.exe) disguised as image/png', () => {
      const exeHeader = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
      const res = verifyMagicBytes('image/png', exeHeader);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.details.detected_signature).toBe('PE/EXE');
      }
    });

    it('blocks Linux ELF executable disguised as application/pdf', () => {
      const elfHeader = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
      const res = verifyMagicBytes('application/pdf', elfHeader);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.details.detected_signature).toBe('ELF');
      }
    });

    it('rejects mismatched header bytes and null-byte text files', () => {
      expect(verifyMagicBytes('image/png', Buffer.from('not-a-png')).ok).toBe(false);
      expect(verifyMagicBytes('application/pdf', Buffer.from('<html>not pdf</html>')).ok).toBe(
        false,
      );
      expect(verifyMagicBytes('text/plain', Buffer.from([0x41, 0x00, 0x42])).ok).toBe(false);
      expect(verifyMagicBytes('image/png', null).ok).toBe(false);
    });
  });

  describe('MetricsService', () => {
    it('records HTTP, attachment, orphan cleanup, and rate-limit metrics cleanly', async () => {
      const metrics = new MetricsService();
      metrics.recordHttpRequest(
        'POST',
        '/api/v1/conversations/cv-01912fc0-0000-7000-8000-000000000001/messages?limit=10',
        201,
        24,
      );
      metrics.recordAttachmentComplete('ready');
      metrics.recordAttachmentComplete('rejected_magic_bytes');
      metrics.recordOrphansCleaned(3);
      metrics.recordRateLimitHit('http_api');

      const output = await metrics.renderMetrics();
      expect(output).toContain('message_service_http_requests_total');
      expect(output).toContain('route="/api/v1/conversations/:cv_id/messages"');
      expect(output).toContain('message_service_attachments_completed_total{outcome="rejected_magic_bytes"} 1');
      expect(output).toContain('message_service_orphan_attachments_cleaned_total 3');
      expect(output).toContain('message_service_rate_limit_hits_total{scope="http_api"} 1');
    });
  });
});
