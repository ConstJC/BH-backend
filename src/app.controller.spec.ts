import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  // The Nest scaffold left this asserting "Hello World!", which this service
  // has never returned — so the only test in the repo was red.
  describe('root', () => {
    it('reports the service identity', () => {
      expect(appController.getHello()).toMatchObject({
        message: expect.any(String) as string,
        version: expect.any(String) as string,
        timestamp: expect.any(String) as string,
      });
    });
  });

  describe('health', () => {
    it('reports ok with an uptime, which is what a load balancer probes', () => {
      const health = appController.getHealth();
      expect(health.status).toBe('ok');
      expect(typeof health.uptime).toBe('number');
    });
  });
});
