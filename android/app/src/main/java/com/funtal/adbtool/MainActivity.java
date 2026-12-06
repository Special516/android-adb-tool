package com.funtal.adbtool;

import android.os.Build;
import android.os.Bundle;

import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 必须在 super.onCreate 之前注册，否则桥接层初始化时找不到插件
        registerPlugin(AdbBridgePlugin.class);
        super.onCreate(savedInstanceState);

        // 主题里已经设过一次，这里再设一遍：启动主题切到应用主题后颜色也不会跳回白色
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(ContextCompat.getColor(this, R.color.adbtool_status_bar));
            getWindow().setNavigationBarColor(ContextCompat.getColor(this, R.color.adbtool_nav_bar));
        }
    }
}
