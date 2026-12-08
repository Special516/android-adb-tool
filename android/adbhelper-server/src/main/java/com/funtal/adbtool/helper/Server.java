package com.funtal.adbtool.helper;

import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.res.AssetManager;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.util.DisplayMetrics;

import java.io.File;
import java.io.FileOutputStream;
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Runs through app_process as shell UID. It is pushed, never installed.
 *
 * 不创建 system context：MIUI 的 Resources 会在 shell uid 下触发
 * "create system assets with illegal uid"，整个 helper 直接退出。
 * 改为直接拿 package service 的 binder，再从 APK 自己的资源里解名称与图标。
 */
public final class Server {
    private static String json(String value) {
        if (value == null) return "null";
        return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", "\\n").replace("\r", "\\r") + "\"";
    }

    private static String arg(String[] args, String key, String fallback) {
        String prefix = key + "=";
        for (String item : args) if (item.startsWith(prefix)) return item.substring(prefix.length());
        return fallback;
    }

    private static void icon(Drawable drawable, File file) throws Exception {
        if (drawable == null) throw new IllegalStateException("no icon resource");
        final int size = 64;
        Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        drawable.setBounds(0, 0, size, size);
        drawable.draw(canvas);
        File parent = file.getParentFile();
        if (!parent.exists() && !parent.mkdirs()) throw new IllegalStateException("cannot create icon directory");
        FileOutputStream output = new FileOutputStream(file);
        bitmap.compress(Bitmap.CompressFormat.PNG, 90, output);
        output.close();
        bitmap.recycle();
    }

    /** API 28 起 versionCode 是 long（高 32 位是 versionCodeMajor），老字段会截断。 */
    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    /** package service 在 shell uid 下可以直接拿到已安装应用列表。 */
    private static List<PackageInfo> installedPackages() throws Exception {
        Object binder = Class.forName("android.os.ServiceManager")
                .getMethod("getService", String.class).invoke(null, "package");
        Object pm = Class.forName("android.content.pm.IPackageManager$Stub")
                .getMethod("asInterface", android.os.IBinder.class).invoke(null, binder);
        // Android 13（API 33）起 flags 参数从 int 改成了 long，按 int 查找会 NoSuchMethodException。
        // 先找 long 版本，找不到再退回老系统的 int 版本。flags 传 0：只要基础信息，不读 meta-data 更快。
        Object result;
        try {
            result = pm.getClass().getMethod("getInstalledPackages", long.class, int.class).invoke(pm, 0L, 0);
        } catch (NoSuchMethodException ignored) {
            result = pm.getClass().getMethod("getInstalledPackages", int.class, int.class).invoke(pm, 0, 0);
        }
        // 新版本返回 ParceledListSlice，老版本直接返回 List。
        if (result instanceof List) {
            @SuppressWarnings("unchecked") List<PackageInfo> list = (List<PackageInfo>) result;
            return list;
        }
        @SuppressWarnings("unchecked")
        List<PackageInfo> list = (List<PackageInfo>) result.getClass().getMethod("getList").invoke(result);
        return list;
    }

    private static final class ResourcesFactory {
        private final Constructor<AssetManager> constructor;
        private final Method addAssetPath;
        private final Map<String, Resources> cache = new HashMap<>();

        ResourcesFactory() throws Exception {
            constructor = AssetManager.class.getDeclaredConstructor();
            constructor.setAccessible(true);
            addAssetPath = AssetManager.class.getDeclaredMethod("addAssetPath", String.class);
            addAssetPath.setAccessible(true);
        }

        /**
         * MIUI 的 MiuiResourcesImpl 在 shell uid 下读不到主题配置，会把自适应图标
         * 降级成只有背景色的位图。直接构造原生 ResourcesImpl 绕开这层主题化。
         */
        private static Resources plainResources(AssetManager assets, DisplayMetrics metrics, Configuration config) {
            try {
                Class<?> implClass = Class.forName("android.content.res.ResourcesImpl");
                Constructor<?> implCtor = null;
                for (Constructor<?> ctor : implClass.getDeclaredConstructors()) {
                    Class<?>[] types = ctor.getParameterTypes();
                    if (types.length >= 3 && types[0] == AssetManager.class
                            && types[1] == DisplayMetrics.class && types[2] == Configuration.class) {
                        implCtor = ctor;
                        break;
                    }
                }
                if (implCtor == null) return null;
                implCtor.setAccessible(true);
                Class<?>[] types = implCtor.getParameterTypes();
                Object[] params = new Object[types.length];
                params[0] = assets;
                params[1] = metrics;
                params[2] = config;
                Object impl = implCtor.newInstance(params);
                Constructor<Resources> resCtor = Resources.class.getDeclaredConstructor(implClass);
                resCtor.setAccessible(true);
                return resCtor.newInstance(impl);
            } catch (Throwable ignored) {
                return null;
            }
        }

        Resources forApp(ApplicationInfo app) throws Exception {
            StringBuilder key = new StringBuilder(app.sourceDir == null ? "" : app.sourceDir);
            if (app.splitSourceDirs != null) {
                for (String split : app.splitSourceDirs) key.append('|').append(split);
            }
            Resources cached = cache.get(key.toString());
            if (cached != null) return cached;

            AssetManager assets = constructor.newInstance();
            if (app.sourceDir != null) addAssetPath.invoke(assets, app.sourceDir);
            if (app.splitSourceDirs != null) {
                for (String split : app.splitSourceDirs) addAssetPath.invoke(assets, split);
            }
            // 有些应用的 label/icon 指向 @android: 资源。
            addAssetPath.invoke(assets, "/system/framework/framework-res.apk");
            DisplayMetrics metrics = new DisplayMetrics();
            metrics.densityDpi = 480;
            metrics.density = 3f;
            Configuration config = new Configuration();
            config.densityDpi = 480;
            Resources resources = plainResources(assets, metrics, config);
            if (resources == null) resources = new Resources(assets, metrics, config);
            cache.put(key.toString(), resources);
            return resources;
        }
    }

    public static void main(String[] args) {
        String root = arg(args, "root", "/data/local/tmp/adbtool");
        String scope = arg(args, "scope", "all");
        try {
            List<PackageInfo> packages = installedPackages();
            ResourcesFactory resourcesFactory = new ResourcesFactory();
            File icons = new File(root, "icons");
            // 每次都会重新生成全部图标；先清空，免得已卸载应用的旧图标一直留着、被电脑端整目录拉回去。
            File[] stale = icons.listFiles();
            if (stale != null) for (File file : stale) file.delete();
            if (!icons.exists()) icons.mkdirs();
            System.out.println("====loading " + packages.size() + " packages====");
            System.out.flush();
            for (PackageInfo info : packages) {
                ApplicationInfo app = info.applicationInfo;
                if (app == null) continue;
                boolean system = (app.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
                if ("third".equals(scope) && system) continue;
                if ("system".equals(scope) && !system) continue;
                String pkg = info.packageName;
                Resources resources = null;
                try {
                    resources = resourcesFactory.forApp(app);
                } catch (Throwable ignored) {
                    // 资源读不到时退回包名和非本地化名称。
                }

                String label = app.nonLocalizedLabel == null ? null : app.nonLocalizedLabel.toString();
                if (label == null && resources != null && app.labelRes != 0) {
                    try {
                        label = resources.getString(app.labelRes);
                    } catch (Throwable ignored) {
                        label = null;
                    }
                }
                if (label == null) label = pkg;

                String iconPath = new File(icons, pkg + ".png").getAbsolutePath();
                boolean hasIcon = false;
                if (resources != null && app.icon != 0) {
                    try {
                        icon(resources.getDrawable(app.icon, null), new File(iconPath));
                        hasIcon = true;
                    } catch (Throwable ignored) {
                        iconPath = "";
                    }
                } else {
                    iconPath = "";
                }
                String apkPath = app.sourceDir == null ? "" : app.sourceDir;
                System.out.println("{\"package\":" + json(pkg)
                        + ",\"label\":" + json(label)
                        + ",\"apkPath\":" + json(apkPath)
                        + ",\"iconPath\":" + json(iconPath)
                        + ",\"hasIcon\":" + hasIcon
                        + ",\"versionName\":" + json(info.versionName)
                        + ",\"versionCode\":" + versionCode(info)
                        + ",\"flags\":" + app.flags
                        + "}");
                System.out.flush();
            }
        } catch (Throwable error) {
            error.printStackTrace();
            System.err.println("helper-error:" + error.getClass().getName() + ":" + error.getMessage());
            System.exit(1);
        }
    }
}
