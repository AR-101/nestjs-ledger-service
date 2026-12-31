import { Body, Controller, Get, Headers, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthenticatedUser } from '../auth/jwt.strategy';
import { CreateDepositDto } from './dto/create-deposit.dto';
import { CreateRefundDto } from './dto/create-refund.dto';
import { CreateTransferDto } from './dto/create-transfer.dto';
import { TransactionView, TransfersService } from './transfers.service';

@Controller()
@UseGuards(JwtAuthGuard)
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Post('transfers')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateTransferDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<TransactionView> {
    return this.transfers.createTransfer(user.userId, dto, idempotencyKey);
  }

  @Post('accounts/:id/deposits')
  deposit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CreateDepositDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<TransactionView> {
    return this.transfers.createDeposit(user.userId, id, dto, idempotencyKey);
  }

  @Get('transfers/:id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<TransactionView> {
    return this.transfers.getForOwner(user.userId, id);
  }

  @Post('transfers/:id/refunds')
  refund(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CreateRefundDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<TransactionView> {
    return this.transfers.createRefund(user.userId, id, dto, idempotencyKey);
  }
}
