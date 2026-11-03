import { ModuleRef } from '@nestjs/core';
import { Queue } from 'bullmq';
import { JobName, QueueCleanType, QueueName } from 'src/enum.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { getMocks } from 'test/utils.js';

const newFailedQueue = (count: number) => {
  const failed = Array.from({ length: count }, (_, index) => `job-${index}`);
  const clean = vitest.fn<Queue['clean']>((grace, limit, type) => {
    expect(grace).toBe(0);
    expect(type).toBe('failed');
    return Promise.resolve(failed.splice(0, limit > 0 ? limit : failed.length));
  });
  return { failed, clean };
};

const newJobRepository = (queue: Pick<Queue, 'clean'>) => {
  const moduleRef = { get: () => queue } as unknown as ModuleRef;
  const { config, event, logger } = getMocks();
  return new JobRepository(
    moduleRef,
    config as unknown as ConfigRepository,
    event as unknown as EventRepository,
    logger as unknown as LoggingRepository,
  );
};

// fork: derived-twins: R6's re-queued jobs must reach BullMQ with their delay
const newQueueingJobRepository = () => {
  const queue = { add: vitest.fn().mockResolvedValue({}), addBulk: vitest.fn().mockResolvedValue([]) };
  const moduleRef = { get: vitest.fn().mockReturnValue(queue) };
  const logger = { setContext: vitest.fn() };
  const sut = new JobRepository(moduleRef as any, {} as any, {} as any, logger as any);
  vitest.spyOn(sut as any, 'getQueueName').mockReturnValue(QueueName.ThumbnailGeneration);
  return { sut, queue };
};

describe(JobRepository.name, () => {
  describe('clear', () => {
    it('should remove every failed job when there are more than a thousand', async () => {
      const queue = newFailedQueue(2500);
      const sut = newJobRepository(queue);

      await expect(sut.clear(QueueName.ThumbnailGeneration, QueueCleanType.Failed)).resolves.toBe(2500);

      expect(queue.failed).toHaveLength(0);
    });
  });

  // fork: derived-twins
  describe('queueAll', () => {
    it('adds a job re-queued to wait for a twin with its delay', async () => {
      const { sut, queue } = newQueueingJobRepository();
      const data = { id: 'asset-1', source: 'upload' as const, twinWaits: 1, delay: 30_000 };

      await sut.queue({ name: JobName.AssetGenerateThumbnails, data });

      expect(queue.add).toHaveBeenCalledWith(JobName.AssetGenerateThumbnails, data, { delay: 30_000 });
      expect(queue.addBulk).not.toHaveBeenCalled();
    });

    it('adds jobs without a delay in bulk, as upstream does', async () => {
      const { sut, queue } = newQueueingJobRepository();

      await sut.queueAll([
        { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1' } },
        { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-2' } },
      ]);

      expect(queue.add).not.toHaveBeenCalled();
      expect(queue.addBulk).toHaveBeenCalledWith([
        expect.objectContaining({ name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1' } }),
        expect.objectContaining({ name: JobName.AssetGenerateThumbnails, data: { id: 'asset-2' } }),
      ]);
    });
  });
});
