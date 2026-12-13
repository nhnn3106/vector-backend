import { Controller } from '@nestjs/common';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import { AppService } from './app.service';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @EventPattern('order.created')
  async handleOrderCreated(@Payload() data: any, @Ctx() context: RmqContext) {
    console.log(`[Dispatcher] Received OrderCreatedEvent:`, data);

    // Process the new order asynchronously
    await this.appService.processNewOrder(data);

    // Manual ack if needed:
    // const channel = context.getChannelRef();
    // const originalMsg = context.getMessage();
    // channel.ack(originalMsg);
  }

  @EventPattern('order.goods-paid.changed')
  async handleGoodsPaidChanged(@Payload() data: any) {
    await this.appService.processGoodsPaidChanged(data);
  }

  @EventPattern('order.cancellation.requested')
  async handleOrderCancellationRequested(
    @Payload() data: any,
    @Ctx() context: RmqContext,
  ) {
    console.log(
      `[Dispatcher] Received cancellation request for order ${data.orderId}`,
    );
    await this.appService.processOrderCancellation(data);
  }

  @EventPattern('enterprise.created')
  async handleEnterpriseCreated(
    @Payload() data: any,
    @Ctx() context: RmqContext,
  ) {
    console.log(`[Dispatcher] Received EnterpriseCreatedMessage:`, data);
    await this.appService.handleEnterpriseCreated(data);
  }

  @EventPattern('user.business.verified')
  async handleEnterpriseVerified(
    @Payload() data: any,
    @Ctx() context: RmqContext,
  ) {
    console.log(`[Dispatcher] Received EnterpriseVerifiedEvent:`, data);
    await this.appService.handleEnterpriseVerified(data);
  }

  @EventPattern('incident.reported')
  async handleIncidentReported(
    @Payload() data: any,
    @Ctx() context: RmqContext,
  ) {
    console.log(`[Dispatcher] Received IncidentReportedEvent:`, data);
    await this.appService.handleIncidentReported(data);
  }

  @EventPattern('accident.check_required')
  async handleAccidentCheckRequired(
    @Payload() data: any,
    @Ctx() context: RmqContext,
  ) {
    console.log(`[Dispatcher] Received AccidentCheckRequiredEvent:`, data);
    await this.appService.handleAccidentCheckRequired(data);
  }

  @EventPattern('accident.confirmed')
  async handleAccidentConfirmed(
    @Payload() data: any,
    @Ctx() context: RmqContext,
  ) {
    console.log(`[Dispatcher] Received AccidentConfirmedEvent:`, data);
    await this.appService.handleAccidentConfirmed(data);
  }

  @EventPattern('driver.status.changed')
  async handleDriverStatusChanged(
    @Payload() data: any,
    @Ctx() context: RmqContext,
  ) {
    console.log(`[Dispatcher] Received DriverStatusChangedEvent:`, data);
    await this.appService.handleDriverBecameAvailable(data);
  }

  @EventPattern('driver.location.recovered')
  async handleDriverLocationRecovered(
    @Payload() data: any,
    @Ctx() context: RmqContext,
  ) {
    console.log(`[Dispatcher] Received DriverLocationRecoveredEvent:`, data);
    await this.appService.handleDriverLocationRecovered(data);
  }
}
