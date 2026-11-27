import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FarmerController } from '../controllers/FarmerController.js';

describe('FarmerController', () => {
  let controller: FarmerController;
  let mockFarmerService: any;

  beforeEach(() => {
    mockFarmerService = {
      getAllFarmers: vi.fn(),
      getFarmerByPhoneNo: vi.fn(),
      createFarmer: vi.fn(),
      updateFarmer: vi.fn(),
      deleteFarmer: vi.fn(),
    };

    controller = new FarmerController(mockFarmerService);
  });

  describe('getAllFarmers', () => {
    it('should return all farmers on success', async () => {
      const mockResult = [{ phoneNo: '+919876543210', profile: { name: 'Ramesh' } }];
      mockFarmerService.getAllFarmers.mockResolvedValue(mockResult);

      const res = await controller.getAllFarmers();
      expect(mockFarmerService.getAllFarmers).toHaveBeenCalled();
      expect(res).toEqual(mockResult);
    });

    it('should throw and log if service throws', async () => {
      mockFarmerService.getAllFarmers.mockRejectedValue(new Error('DB failure'));

      await expect(controller.getAllFarmers()).rejects.toThrow('DB failure');
    });
  });

  describe('getFarmerByPhoneNo', () => {
    it('should return farmer profile by phone number', async () => {
      const mockResult = { phoneNo: '+919876543210', profile: { name: 'Ramesh' } };
      mockFarmerService.getFarmerByPhoneNo.mockResolvedValue(mockResult);

      const res = await controller.getFarmerByPhoneNo('+919876543210');
      expect(mockFarmerService.getFarmerByPhoneNo).toHaveBeenCalledWith('+919876543210');
      expect(res).toEqual(mockResult);
    });

    it('should rethrow errors when lookup fails', async () => {
      mockFarmerService.getFarmerByPhoneNo.mockRejectedValue(new Error('Farmer not found'));

      await expect(controller.getFarmerByPhoneNo('+910000000000')).rejects.toThrow('Farmer not found');
    });
  });

  describe('createFarmer', () => {
    it('should create farmer profile with valid payload', async () => {
      const body = {
        phoneNo: '+919876543210',
        profile: { name: 'Suresh', state: 'Punjab' } as any,
      };
      mockFarmerService.createFarmer.mockResolvedValue({ success: true, ...body });

      const res = await controller.createFarmer(body);
      expect(mockFarmerService.createFarmer).toHaveBeenCalledWith(body.phoneNo, body.profile);
      expect(res).toEqual({ success: true, ...body });
    });

    it('should rethrow error on create failure', async () => {
      mockFarmerService.createFarmer.mockRejectedValue(new Error('Phone already exists'));

      await expect(
        controller.createFarmer({ phoneNo: '+919876543210', profile: {} as any }),
      ).rejects.toThrow('Phone already exists');
    });
  });

  describe('updateFarmer', () => {
    it('should update farmer profile for given phone number', async () => {
      const profile = { name: 'Ramesh Kumar', state: 'Haryana' } as any;
      mockFarmerService.updateFarmer.mockResolvedValue({ phoneNo: '+919876543210', profile });

      const res = await controller.updateFarmer('+919876543210', { profile });
      expect(mockFarmerService.updateFarmer).toHaveBeenCalledWith('+919876543210', profile);
      expect(res).toEqual({ phoneNo: '+919876543210', profile });
    });

    it('should rethrow error on update failure', async () => {
      mockFarmerService.updateFarmer.mockRejectedValue(new Error('Update failed'));

      await expect(
        controller.updateFarmer('+919876543210', { profile: {} as any }),
      ).rejects.toThrow('Update failed');
    });
  });

  describe('deleteFarmer', () => {
    it('should delete farmer profile by phone number', async () => {
      mockFarmerService.deleteFarmer.mockResolvedValue({ success: true });

      const res = await controller.deleteFarmer('+919876543210');
      expect(mockFarmerService.deleteFarmer).toHaveBeenCalledWith('+919876543210');
      expect(res).toEqual({ success: true });
    });

    it('should rethrow error on delete failure', async () => {
      mockFarmerService.deleteFarmer.mockRejectedValue(new Error('Delete error'));

      await expect(controller.deleteFarmer('+919876543210')).rejects.toThrow('Delete error');
    });
  });
});
